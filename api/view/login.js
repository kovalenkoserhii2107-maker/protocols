// Вхід в інтерфейс через Google: лише адреса акаунта (openid email), доступ до Диска не запитується.
import { OAuth2Client } from "google-auth-library";
import { sign } from "../../src/secrets.js";
import { baseUrl } from "../../src/runtime.js";

export default function (req, res) {
  const env = process.env;
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, `${baseUrl(req)}/api/oauth/callback`);
  const state = sign({ n: Math.random().toString(36).slice(2), m: "view" }, env.SESSION_SECRET, 600);
  res.setHeader("Set-Cookie", `kp_state=${state}; Path=/api/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
  res.redirect(302, client.generateAuthUrl({ scope: ["openid", "email"], state, prompt: "select_account" }));
}
