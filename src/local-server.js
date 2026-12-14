"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const mcpHandler = require("./mcp-handler.js");

const PORT = Number.parseInt(process.env.PORT || "3030", 10);
const serverCardPath = path.join(__dirname, "..", ".well-known", "mcp", "server-card.json");

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || "/").split("?", 1)[0];

  if (pathname === "/.well-known/mcp/server-card.json" && req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(fs.readFileSync(serverCardPath, "utf8"));
  }

  if (pathname === "/mcp" || pathname === "/mcp/" || pathname === "/api/mcp") {
    return mcpHandler(req, res);
  }

  res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
  return res.end(JSON.stringify({ error: "Not Found", endpoints: ["/mcp", "/.well-known/mcp/server-card.json"] }));
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`tfs-mcp-public-server listening on http://localhost:${PORT}/mcp`);
  });
}

module.exports = server;
