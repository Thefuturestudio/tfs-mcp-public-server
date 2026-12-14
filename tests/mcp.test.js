"use strict";

const assert = require("node:assert/strict");
const { describe, it, beforeEach } = require("node:test");
const { createMcpHandler } = require("../src/mcp-handler.js");

function mockRes() {
  const headers = {};
  let statusCode = 200;
  let body = "";
  return {
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(obj) {
      body = JSON.stringify(obj);
      return this;
    },
    end(str = "") {
      body = String(str);
      return this;
    },
    get result() {
      return {
        statusCode,
        headers,
        body,
        json: body ? JSON.parse(body) : null,
      };
    },
  };
}

describe("tfs-mcp-public-server", () => {
  let handler;

  beforeEach(() => {
    handler = createMcpHandler({ rateLimitQuota: 10 });
  });

  it("returns capability discovery metadata on GET /mcp", async () => {
    const res = mockRes();
    await handler({ method: "GET", headers: { host: "example.com" } }, res);
    assert.equal(res.result.statusCode, 200);
    assert.equal(res.result.json.protocolVersion, "2025-06-18");
    assert.equal(res.result.json.transport.endpoint, "https://example.com/mcp");
    assert.equal(res.result.json.tools.length, 2);
    assert.match(res.result.headers["ratelimit-policy"], /"public-mcp";q=10;w=60/);
  });

  it("handles initialize and tools/list over JSON-RPC 2.0", async () => {
    const initRes = mockRes();
    await handler(
      { method: "POST", headers: {}, body: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} } },
      initRes
    );
    assert.equal(initRes.result.statusCode, 200);
    assert.equal(initRes.result.json.result.protocolVersion, "2025-06-18");

    const listRes = mockRes();
    await handler({ method: "POST", headers: {}, body: { jsonrpc: "2.0", id: 2, method: "tools/list" } }, listRes);
    assert.equal(listRes.result.statusCode, 200);
    assert.deepEqual(
      listRes.result.json.result.tools.map((t) => t.name),
      ["search_site", "get_site_context"]
    );
  });

  it("returns ranked bilingual results for search_site", async () => {
    const res = mockRes();
    await handler(
      {
        method: "POST",
        headers: {},
        body: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "search_site", arguments: { query: "automatizacion whatsapp panama", lang: "es" } },
        },
      },
      res
    );
    assert.equal(res.result.statusCode, 200);
    assert.equal(res.result.json.result.isError, false);
    assert.ok(res.result.json.result.structuredContent.results.length >= 1);
    assert.equal(res.result.json.result.structuredContent.results[0].lang, "es");
  });

  it("returns canonical facts for get_site_context", async () => {
    const res = mockRes();
    await handler(
      {
        method: "POST",
        headers: {},
        body: { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "get_site_context", arguments: {} } },
      },
      res
    );
    assert.equal(res.result.statusCode, 200);
    assert.equal(res.result.json.result.structuredContent.name, "The Future Studio");
    assert.equal(res.result.json.result.structuredContent.contact.phone, "+507 6562 3675");
  });

  it("returns 202 for notifications and 429 when rate quota is exceeded", async () => {
    const notifRes = mockRes();
    await handler(
      { method: "POST", headers: { "x-forwarded-for": "203.0.113.10" }, body: { jsonrpc: "2.0", method: "notifications/initialized" } },
      notifRes
    );
    assert.equal(notifRes.result.statusCode, 202);

    const tightHandler = createMcpHandler({ rateLimitQuota: 2 });
    for (let i = 0; i < 2; i += 1) {
      const ok = mockRes();
      await tightHandler({ method: "GET", headers: { "x-forwarded-for": "203.0.113.99" } }, ok);
      assert.equal(ok.result.statusCode, 200);
    }
    const limited = mockRes();
    await tightHandler({ method: "GET", headers: { "x-forwarded-for": "203.0.113.99" } }, limited);
    assert.equal(limited.result.statusCode, 429);
    assert.ok(Number(limited.result.headers["retry-after"]) >= 1);
  });
});
