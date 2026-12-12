// Вхід у конектор: перевіряємо запит Claude і відправляємо на вхід через Google (лише openid та email, без Диска).
import { OAuth2Client } from "google-auth-library";
import { checkAuthorize, OAuthError } from "../../src/oauth.js";
import { sign } from "../../src/secrets.js";
import { runtime, baseUrl } from "../../src/runtime.js";
export default async function (req, res) {
  const env = process.env;
  let a;
  try { a = await checkAuthorize(runtime().store, req.query || {}); }
  catch (e) { if (e instanceof OAuthError) { res.status(400).send(`Помилка входу: ${e.message}`); return; } throw e; }
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, `${baseUrl(req)}/api/oauth/callback`);
  const state = sign({ mode: "mcp", ...a }, env.SESSION_SECRET, 600);
  res.setHeader("Set-Cookie", `kp_state=${state}; Path=/api/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
  res.redirect(302, client.generateAuthUrl({ scope: ["openid", "email"], state, prompt: "select_account" }));
}
