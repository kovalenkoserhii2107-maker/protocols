// MCP-ендпойнт для Claude: https://<проєкт>.vercel.app/mcp/<ключ>
import { createMcpHandler } from "../../src/http.js";
import { runtime } from "../../src/runtime.js";

let handler;
export default function (req, res) {
  const rt = runtime();
  handler ??= createMcpHandler(rt);
  return handler(req, res);
}
export const config = { maxDuration: 60 };
