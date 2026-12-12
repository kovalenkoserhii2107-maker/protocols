// Локальний запуск: дані в пам'яті, Drive вимкнено (якщо не задано GOOGLE_* і DRIVE_REFRESH_TOKEN).
// node src/local.js  →  http://localhost:8787/mcp/<MCP_TOKENS ключ>
import http from "node:http";
import { createMemoryStore } from "./store/memory.js";
import { createDrive } from "./drive.js";
import { createMcpHandler, parseTokens } from "./http.js";

const tokens = parseTokens(process.env.MCP_TOKENS || "Локально:local-dev-token-local-dev-token-0001");
const handle = createMcpHandler({
  store: createMemoryStore(),
  drive: createDrive({ clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET, getRefreshToken: async () => process.env.DRIVE_REFRESH_TOKEN || null }),
  tokens,
});
const port = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  req.body = body ? JSON.parse(body) : undefined;
  handle(req, res);
}).listen(port, () => console.log(`MCP: http://localhost:${port}/mcp/${tokens[0].token}`));
