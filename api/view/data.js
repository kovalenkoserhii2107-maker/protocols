import { runtime } from "../../src/runtime.js";
import { viewSession, viewData } from "../../src/viewer.js";

export default async function (req, res) {
  res.setHeader("Cache-Control", "no-store");
  const { store, drive, env } = runtime();
  const me = await viewSession(req, env, store);
  if (!me) { res.status(401).json({ error: "login" }); return; }
  res.json(await viewData(store, drive, me));
}
