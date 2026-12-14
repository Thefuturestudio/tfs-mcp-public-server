"use strict";

const crypto = require("node:crypto");
const { loadJson, searchIndex, formatSearchMarkdown } = require("./search.js");

const PROTOCOL_VERSION = "2025-06-18";
const DEFAULT_QUOTA = 120;
const DEFAULT_WINDOW_SECONDS = 60;
const RATE_LIMIT_POLICY = "public-mcp";
const MAX_BODY_BYTES = 16384;

const TOOLS = Object.freeze([
  {
    name: "search_site",
    title: "Search Public Site",
    description:
      "Search indexed public English and Spanish pages and return ranked Markdown snippets with canonical URLs.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          minLength: 1,
          maxLength: 512,
          description: "Keywords or natural-language query in English or Spanish.",
        },
        lang: {
          type: "string",
          enum: ["en", "es"],
          description: "Optional language filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          default: 5,
          description: "Maximum number of results to return.",
        },
      },
      required: ["query"],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_site_context",
    title: "Get Canonical Site Context",
    description:
      "Return canonical structured public company facts: services, starting pricing, languages, markets, safety boundaries, and verified URLs.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
]);

function headerValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

function originForRequest(req, fallbackOrigin) {
  const proto = String(headerValue(req && req.headers && req.headers["x-forwarded-proto"]) || "https")
    .split(",", 1)[0]
    .trim();
  const host = String(
    headerValue(req && req.headers && (req.headers["x-forwarded-host"] || req.headers.host)) || ""
  )
    .split(",", 1)[0]
    .trim();
  if (!host) return fallbackOrigin;
  return `${proto === "http" ? "http" : "https"}://${host}`;
}

function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return Promise.resolve(req.body);
    const raw = Buffer.isBuffer(req.body)
      ? req.body.toString("utf8", 0, MAX_BODY_BYTES)
      : String(req.body).slice(0, MAX_BODY_BYTES);
    try {
      return Promise.resolve(JSON.parse(raw));
    } catch {
      return Promise.resolve(null);
    }
  }
  if (typeof req.on !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (total < MAX_BODY_BYTES) {
        chunks.push(buf.subarray(0, MAX_BODY_BYTES - total));
        total += buf.length;
      }
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

function jsonRpcError(id, code, message) {
  return {
    jsonrpc: "2.0",
    id: id === undefined ? null : id,
    error: { code, message },
  };
}

function createMcpHandler(options = {}) {
  const siteContext = options.siteContext || loadJson("config/site-context.json", {});
  const indexData = options.searchIndex || loadJson("config/search-index.json", { documents: [] });
  const quota = Number.isInteger(options.rateLimitQuota) ? options.rateLimitQuota : DEFAULT_QUOTA;
  const windowSeconds = Number.isInteger(options.rateLimitWindowSeconds)
    ? options.rateLimitWindowSeconds
    : DEFAULT_WINDOW_SECONDS;
  const serverInfo = Object.freeze(
    options.serverInfo || {
      name: "tfs-mcp-public-server",
      title: `${siteContext.name || "Public Site"} MCP Server`,
      version: "1.0.0",
    }
  );
  const fallbackOrigin = String(siteContext.url || "https://thefuturestudio.online").replace(/\/+$/, "");
  const rateWindows = new Map();

  function clientPartition(req) {
    const forwarded = headerValue(req && req.headers && req.headers["x-forwarded-for"]);
    const realIp = headerValue(req && req.headers && req.headers["x-real-ip"]);
    const source = String(forwarded || realIp || "anonymous").split(",", 1)[0].trim();
    return crypto.createHash("sha256").update(source || "anonymous").digest("hex").slice(0, 24);
  }

  function consumeRateLimit(req, now = Date.now()) {
    const key = clientPartition(req);
    let win = rateWindows.get(key);
    if (!win || now >= win.resetAt) {
      win = { count: 0, resetAt: now + windowSeconds * 1000 };
    }
    win.count += 1;
    rateWindows.set(key, win);
    if (rateWindows.size > 2048) {
      for (const [candidate, val] of rateWindows) {
        if (now >= val.resetAt || rateWindows.size > 2048) rateWindows.delete(candidate);
      }
    }
    const reset = Math.max(1, Math.ceil((win.resetAt - now) / 1000));
    return {
      allowed: win.count <= quota,
      limit: quota,
      remaining: Math.max(0, quota - win.count),
      reset,
    };
  }

  function setStatus(res, status) {
    if (typeof res.status === "function") res.status(status);
    else res.statusCode = status;
  }

  function setCommonHeaders(res, rate) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Accept, Content-Type, MCP-Protocol-Version, Mcp-Session-Id");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("MCP-Protocol-Version", PROTOCOL_VERSION);
    if (rate) {
      res.setHeader("RateLimit-Policy", `"${RATE_LIMIT_POLICY}";q=${rate.limit};w=${windowSeconds}`);
      res.setHeader("RateLimit", `"${RATE_LIMIT_POLICY}";r=${rate.remaining};t=${rate.reset}`);
    }
  }

  function sendJson(res, status, payload, rate) {
    setCommonHeaders(res, rate);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    setStatus(res, status);
    if (typeof res.json === "function") return res.json(payload);
    return res.end(JSON.stringify(payload));
  }

  function handleRpcMessage(message) {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return jsonRpcError(message && message.id, -32600, "Invalid JSON-RPC 2.0 request.");
    }

    const { id, method, params } = message;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo,
          instructions: `Read-only public MCP server for ${siteContext.name || fallbackOrigin}. Use search_site to find public pages or get_site_context for canonical facts.`,
        },
      };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }

    if (method === "tools/call") {
      const toolName = params && typeof params.name === "string" ? params.name : "";
      const args = params && params.arguments && typeof params.arguments === "object" ? params.arguments : {};

      if (toolName === "get_site_context") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(siteContext, null, 2) }],
            structuredContent: siteContext,
            isError: false,
          },
        };
      }

      if (toolName === "search_site") {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (!query) {
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: "Missing required argument: query (non-empty string)." }],
              isError: true,
            },
          };
        }
        const searchResult = searchIndex(indexData, query, { limit: args.limit || 5, lang: args.lang });
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: formatSearchMarkdown(searchResult) }],
            structuredContent: searchResult,
            isError: false,
          },
        };
      }

      return jsonRpcError(id, -32602, `Unknown tool: ${toolName}`);
    }

    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }

  async function handler(req, res) {
    const method = String(req.method || "GET").toUpperCase();

    if (method === "OPTIONS") {
      setCommonHeaders(res, null);
      res.setHeader("Allow", "POST, GET, OPTIONS");
      setStatus(res, 204);
      return res.end();
    }

    const rate = consumeRateLimit(req);
    if (!rate.allowed) {
      res.setHeader("Retry-After", String(rate.reset));
      return sendJson(res, 429, jsonRpcError(null, -32000, `Rate limit exceeded. Retry in ${rate.reset} seconds.`), rate);
    }

    if (method === "GET") {
      const origin = originForRequest(req, fallbackOrigin);
      return sendJson(
        res,
        200,
        {
          serverInfo,
          protocolVersion: PROTOCOL_VERSION,
          transport: { type: "streamable-http", endpoint: `${origin}/mcp` },
          capabilities: { tools: true },
          tools: TOOLS.map(({ name, description }) => ({ name, description })),
          serverCard: `${origin}/.well-known/mcp/server-card.json`,
        },
        rate
      );
    }

    if (method !== "POST") {
      res.setHeader("Allow", "POST, GET, OPTIONS");
      return sendJson(res, 405, jsonRpcError(null, -32600, "Method Not Allowed. Send JSON-RPC 2.0 POST requests to /mcp."), rate);
    }

    const body = await readJsonBody(req);
    if (!body) {
      return sendJson(res, 400, jsonRpcError(null, -32700, "Parse error: expected valid JSON-RPC 2.0 body."), rate);
    }

    if (Array.isArray(body)) {
      const replies = body.map(handleRpcMessage).filter(Boolean);
      if (!replies.length) {
        setCommonHeaders(res, rate);
        setStatus(res, 202);
        return res.end();
      }
      return sendJson(res, 200, replies, rate);
    }

    const reply = handleRpcMessage(body);
    if (reply === null) {
      setCommonHeaders(res, rate);
      setStatus(res, 202);
      return res.end();
    }
    return sendJson(res, 200, reply, rate);
  }

  handler.resetRateLimits = () => rateWindows.clear();
  handler.TOOLS = TOOLS;
  handler.SERVER_INFO = serverInfo;
  handler.PROTOCOL_VERSION = PROTOCOL_VERSION;
  return handler;
}

const defaultHandler = createMcpHandler();

module.exports = defaultHandler;
module.exports.createMcpHandler = createMcpHandler;
module.exports.TOOLS = TOOLS;
module.exports.PROTOCOL_VERSION = PROTOCOL_VERSION;
