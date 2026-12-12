// MCP-ендпойнт для Claude з входом через OAuth: https://<проєкт>.vercel.app/mcp
// Ключ не в адресі, а в заголовку Authorization, тож не потрапляє в журнали запитів.
import { createMcpHandler } from "../../src/http.js";
import { runtime, baseUrl } from "../../src/runtime.js";
import { allowedEmail } from "../oauth/callback.js";

let handler;
export default function (req, res) {
  const rt = runtime();
  handler ??= createMcpHandler({
    ...rt,
    allowed: (email) => allowedEmail(email, true, process.env.ALLOWED_EMAILS),
    resourceMetadata: (r) => `${baseUrl(r)}/.well-known/oauth-protected-resource`,
  });
  return handler(req, res);
}
export const config = { maxDuration: 60 };
