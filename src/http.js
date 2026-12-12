// HTTP-обробник MCP (Streamable HTTP, без сесій). Кожен запит — новий сервер.
// Доступ: секретний ключ у шляху, /mcp/<ключ>. Кожен ключ належить одній людині,
// її ім'я потрапляє в журнал змін («хто змінив»).
import { timingSafeEqual, createHash } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildServer } from "./tools.js";
import { bearerActor } from "./oauth.js";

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

// Особисті ключі, які людина сама отримала на сторінці /connect після входу через Google.
// У базі лежить лише SHA-256 ключа, сам ключ бачить тільки вона.
export const keyHash = (token) => createHash("sha256").update(String(token)).digest("hex");
async function whoIsStored(store, given) {
  if (!given || given.length < 32 || !store?.get) return null;
  const rec = await store.get("mcp_keys", keyHash(given)).catch(() => null);
  return rec && rec.active ? rec.name : null;
}

// /mcp — OAuth (токен у заголовку Authorization, не в адресі); /mcp/<ключ> — старий спосіб, поки не вимкнено.
export function createMcpHandler({ store, drive, tokens, allowed = () => true, resourceMetadata, legacyKeys = true }) {
  return async function handle(req, res) {
    const m = (req.path || new URL(req.url, "http://x").pathname).match(/\/mcp\/([^/]+)\/?$/);
    let actor;
    if (m && m[1] !== "") {
      const given = decodeURIComponent(m[1]);
      actor = whoIs(tokens, given) || (legacyKeys && await whoIsStored(store, given));
      if (!actor) { res.statusCode = 404; return res.end("Not found"); }
    } else {
      actor = await bearerActor(store, req.headers?.authorization, allowed);
      if (!actor) {
        res.statusCode = 401;
        if (resourceMetadata) res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${resourceMetadata(req)}"`);
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({ error: "invalid_token", error_description: "Sign in through the connector" }));
      }
    }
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
