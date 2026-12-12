// Динамічна реєстрація клієнта (Claude реєструє себе сам, коли додають конектор).
import { registerClient, OAuthError } from "../../src/oauth.js";
import { runtime } from "../../src/runtime.js";
export default async function (req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") { res.setHeader("Access-Control-Allow-Headers", "content-type"); res.status(204).end(); return; }
  if (req.method !== "POST") { res.status(405).end(); return; }
  try { res.status(201).json(await registerClient(runtime().store, req.body || {})); }
  catch (e) { if (e instanceof OAuthError) res.status(e.status).json({ error: e.code, error_description: e.message }); else throw e; }
}
