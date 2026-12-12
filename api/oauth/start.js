// Крок 1 підключення Диска. Посилання /connect без ключа: хто може підключити Диск,
// вирішує callback за адресою Google-акаунта (змінна ALLOWED_EMAILS у Vercel).
import { OAuth2Client } from "google-auth-library";
import { DRIVE_SCOPES } from "../../src/drive.js";
import { sign } from "../../src/secrets.js";
import { baseUrl } from "../../src/runtime.js";

export default function (req, res) {
  const env = process.env;
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, `${baseUrl(req)}/api/oauth/callback`);
  const state = sign({ n: Math.random().toString(36).slice(2) }, env.SESSION_SECRET, 600);
  res.setHeader("Set-Cookie", `kp_state=${state}; Path=/api/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
  res.redirect(302, client.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: DRIVE_SCOPES, state, include_granted_scopes: false }));
}
