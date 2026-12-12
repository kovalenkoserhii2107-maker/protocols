// Крок 2: Google повертає код; міняємо його на refresh token і зберігаємо зашифрованим.
import { OAuth2Client } from "google-auth-library";
import { encrypt, sign, verify, cookie } from "../../src/secrets.js";
import { runtime, baseUrl } from "../../src/runtime.js";
import { issueCode } from "../../src/oauth.js";

// Адреси Google-акаунтів, яким дозволено підключати Диск (через кому). Порожньо — нікому.
export function allowedEmail(email, verified, list) {
  if (!email || verified !== true) return false;
  const allowed = String(list || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return allowed.includes(String(email).trim().toLowerCase());
}

export default async function (req, res) {
  const env = process.env;
  const { code, state, error } = req.query;
  if (error) { res.redirect(302, `/connect.html#error=${encodeURIComponent(error)}`); return; }
  if (!state || state !== cookie(req, "kp_state") || !verify(state, env.SESSION_SECRET)) { res.status(400).send("Сесія підключення застаріла. Почніть спочатку."); return; }
  const st = verify(state, env.SESSION_SECRET);
  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, `${baseUrl(req)}/api/oauth/callback`);
  const { tokens } = await client.getToken(code);
  if (st.mode === "mcp") {
    // Вхід у конектор Claude: Google лише підтверджує адресу, токени Google не зберігаємо.
    const p = (await client.verifyIdToken({ idToken: tokens.id_token, audience: env.GOOGLE_CLIENT_ID })).getPayload();
    await client.revokeToken(tokens.access_token).catch(() => {});
    res.setHeader("Set-Cookie", `kp_state=; Path=/api/oauth; Max-Age=0`);
    if (!allowedEmail(p.email, p.email_verified, env.ALLOWED_EMAILS)) { res.status(403).send("Цей акаунт Google не має доступу до журналу."); return; }
    const authCode = await issueCode(runtime().store, { client_id: st.client_id, redirect_uri: st.redirect_uri, code_challenge: st.code_challenge, email: p.email });
    const back = new URL(st.redirect_uri);
    back.searchParams.set("code", authCode);
    if (st.state !== undefined) back.searchParams.set("state", st.state);
    res.redirect(302, back.toString());
    return;
  }
  if (!tokens.refresh_token) { res.status(400).send("Google не видав постійного доступу. Відкличте доступ застосунку в налаштуваннях Google-акаунта і підключіть ще раз."); return; }
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: env.GOOGLE_CLIENT_ID });
  const payload = ticket.getPayload();
  const email = payload.email;
  if (!allowedEmail(email, payload.email_verified, env.ALLOWED_EMAILS)) {
    await client.revokeToken(tokens.refresh_token).catch(() => {});
    res.setHeader("Set-Cookie", `kp_state=; Path=/api/oauth; Max-Age=0`);
    res.status(403).send("Цей акаунт Google не має доступу до журналу. Увійдіть з тією адресою, яку вам дали для журналу.");
    return;
  }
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
