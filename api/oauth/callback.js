// Крок 2: Google повертає код; міняємо його на refresh token і зберігаємо зашифрованим.
import { OAuth2Client } from "google-auth-library";
import { encrypt, sign, verify, cookie } from "../../src/secrets.js";
import { runtime, baseUrl } from "../../src/runtime.js";

export default async function (req, res) {
  const env = process.env;
  const { code, state, error } = req.query;
  if (error) { res.redirect(302, `/connect.html#error=${encodeURIComponent(error)}`); return; }
  if (!state || state !== cookie(req, "kp_state") || !verify(state, env.SESSION_SECRET)) { res.status(400).send("Сесія підключення застаріла. Почніть спочатку."); return; }
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, `${baseUrl(req)}/api/oauth/callback`);
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) { res.status(400).send("Google не видав постійного доступу. Відкличте доступ застосунку в налаштуваннях Google-акаунта і підключіть ще раз."); return; }
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: env.GOOGLE_CLIENT_ID });
  const email = ticket.getPayload().email;
  const { store } = runtime();
  await store.setSecret("drive_refresh_token", encrypt(tokens.refresh_token, env.TOKEN_ENC_KEY));
  await store.put("settings", "drive", { id: "drive", connected: true, email, connectedAt: new Date().toISOString() });
  const sess = sign({ email }, env.SESSION_SECRET, 1800);
  res.setHeader("Set-Cookie", [
    `kp_state=; Path=/api/oauth; Max-Age=0`,
    `kp_sess=${sess}; Path=/api; HttpOnly; Secure; SameSite=Lax; Max-Age=1800`,
  ]);
  res.redirect(302, "/connect.html#step=pick");
}
