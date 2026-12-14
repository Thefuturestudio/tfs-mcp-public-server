# tfs-mcp-public-server

Zero-dependency, stateless **Streamable HTTP MCP server** (`2025-06-18`) for exposing read-only public website search and canonical company context to AI agents.

Built by **[The Future Studio](https://thefuturestudio.online/developers/)** as the open-source reference architecture behind our live public endpoint at `https://thefuturestudio.online/mcp` (published on the Official MCP Registry as `online.thefuturestudio/public-mcp`).

## Why Stateless Streamable HTTP for Public Websites?

Most business websites do not need OAuth, databases, or stateful SSE sessions just to answer *"What do you sell, what does it cost, and where is your documentation?"* cleanly for AI agents.

This server gives any static or serverless website:
- **Protocol `2025-06-18` Streamable HTTP** over a single `/mcp` route (`GET` discovery, `POST` JSON-RPC 2.0, `OPTIONS` CORS, `202` notifications, batch support).
- **Zero runtime npm dependencies** — pure Node.js (`>=18.18`), cold-starts in milliseconds on Vercel Serverless Functions or any Node host.
- **Two read-only tools** with MCP safety annotations (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`):
  - `search_site` — accent-insensitive bilingual (EN/ES) IDF-weighted search returning ranked Markdown snippets + structured JSON.
  - `get_site_context` — canonical structured company facts, pricing tiers, safety boundaries, and verified URLs.
- **RFC-style Rate Limiting** (`RateLimit`, `RateLimit-Policy`, `Retry-After` on `429`) using SHA-256 hashed client partitions (no raw IP storage).
- **MCP Server Card v1** ready at `/.well-known/mcp/server-card.json`.

## Quick Start

```bash
git clone https://github.com/Thefuturestudio/tfs-mcp-public-server.git
cd tfs-mcp-public-server
npm test
npm start
```

The server listens on `http://localhost:3030/mcp` (override with `PORT`).

### Smoke Test with `curl`

```bash
# 1. Capability discovery
curl -s http://localhost:3030/mcp | jq

# 2. MCP initialize handshake
curl -s -X POST http://localhost:3030/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' | jq

# 3. Search public pages
curl -s -X POST http://localhost:3030/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search_site","arguments":{"query":"whatsapp automation","lang":"en"}}}' | jq
```

## Adapt to Your Own Website in 2 Minutes

1. Replace [`config/site-context.json`](config/site-context.json) with your organization's canonical facts, pricing, and links.
2. Replace [`config/search-index.json`](config/search-index.json) with your indexed public pages.
3. Update [`.well-known/mcp/server-card.json`](.well-known/mcp/server-card.json) with your production domain.
4. Deploy directly to Vercel (`vercel.json` is preconfigured) — zero environment variables required.

## Live Production Reference

- Developer reference & live endpoints: [https://thefuturestudio.online/developers/](https://thefuturestudio.online/developers/)
- Live MCP Server Card: [https://thefuturestudio.online/.well-known/mcp/server-card.json](https://thefuturestudio.online/.well-known/mcp/server-card.json)
- Companion tools:
  - [`agent-ready-level5-checklist`](https://github.com/Thefuturestudio/agent-ready-level5-checklist) — CLI verifier & Level 1–5 checklist
  - [`agent-native-level5-starter`](https://github.com/Thefuturestudio/agent-native-level5-starter) — Full deployable Level-5 Vercel starter template

## License

MIT — Copyright (c) 2026 The Future Studio Agency, LLC.
