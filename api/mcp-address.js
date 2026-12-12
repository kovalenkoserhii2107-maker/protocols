// Особиста адреса MCP для Claude. Видається лише людині, що щойно увійшла через Google
// з дозволеною адресою (сесія kp_sess). Кожне натискання робить нову адресу, стара перестає діяти.
import { randomBytes } from "node:crypto";
import { verify, cookie } from "../src/secrets.js";
import { runtime, baseUrl } from "../src/runtime.js";
import { keyHash } from "../src/http.js";
import { allowedEmail } from "./oauth/callback.js";

export default async function (req, res) {
  const env = process.env;
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") { res.status(405).json({ error: "POST" }); return; }
  const sess = verify(cookie(req, "kp_sess"), env.SESSION_SECRET);
  if (!sess || !allowedEmail(sess.email, true, env.ALLOWED_EMAILS)) { res.status(401).json({ error: "Спочатку увійдіть через Google на цій сторінці." }); return; }
  const { store } = runtime();
  const owner = await store.get("mcp_owners", sess.email);
  if (owner?.hash) await store.del("mcp_keys", owner.hash);
  const token = randomBytes(32).toString("base64url");
  const hash = keyHash(token);
  await store.put("mcp_keys", hash, { name: sess.email, active: true, createdAt: new Date().toISOString() });
  await store.put("mcp_owners", sess.email, { hash });
  res.json({ url: `${baseUrl(req)}/mcp/${token}` });
}
