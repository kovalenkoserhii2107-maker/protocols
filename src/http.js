// HTTP-обробник MCP (Streamable HTTP, без сесій). Кожен запит — новий сервер.
// Доступ: секретний ключ у шляху, /mcp/<ключ>. Кожен ключ належить одній людині,
// її ім'я потрапляє в журнал змін («хто змінив»).
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildServer } from "./tools.js";

// MCP_TOKENS="Тетяна:довгий-ключ,Сергій:інший-ключ"
export function parseTokens(spec = "") {
  return spec.split(",").map((x) => x.trim()).filter(Boolean).map((pair) => {
    const i = pair.lastIndexOf(":");
    return { name: pair.slice(0, i), token: pair.slice(i + 1) };
  }).filter((t) => t.name && t.token.length >= 32);
}

function whoIs(tokens, given) {
  const g = Buffer.from(given || "");
  for (const t of tokens) {
    const b = Buffer.from(t.token);
    if (b.length === g.length && timingSafeEqual(b, g)) return t.name;
  }
  return null;
}

export function createMcpHandler({ store, drive, tokens }) {
  return async function handle(req, res) {
    const m = (req.path || new URL(req.url, "http://x").pathname).match(/\/mcp\/([^/]+)\/?$/);
    const actor = m && whoIs(tokens, decodeURIComponent(m[1]));
    if (!actor) { res.statusCode = 404; return res.end("Not found"); }
    if (req.method !== "POST") {
      res.statusCode = 405; res.setHeader("Allow", "POST");
      return res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));
    }
    const server = buildServer({ store, drive, actor });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error(e);
      if (!res.headersSent) { res.statusCode = 500; res.end("Internal error"); }
    }
  };
}
