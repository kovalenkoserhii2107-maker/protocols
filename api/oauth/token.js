import { token, OAuthError } from "../../src/oauth.js";
import { runtime } from "../../src/runtime.js";
import { allowedEmail } from "./callback.js";
export default async function (req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") { res.setHeader("Access-Control-Allow-Headers", "content-type, authorization"); res.status(204).end(); return; }
  if (req.method !== "POST") { res.status(405).end(); return; }
  let body = req.body || {};
  if (typeof body === "string") body = Object.fromEntries(new URLSearchParams(body));
  try { res.json(await token(runtime().store, body, (e) => allowedEmail(e, true, process.env.ALLOWED_EMAILS))); }
  catch (e) { if (e instanceof OAuthError) res.status(e.status).json({ error: e.code, error_description: e.message }); else throw e; }
}
