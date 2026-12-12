// Короткочасний доступ для Google Picker на сторінці /connect (лише після згоди, 30 хв).
import { verify, cookie } from "../../src/secrets.js";
import { runtime } from "../../src/runtime.js";

export default async function (req, res) {
  const env = process.env;
  const sess = verify(cookie(req, "kp_sess"), env.SESSION_SECRET);
  if (!sess) { res.status(401).json({ error: "Потрібно спочатку дати згоду Google." }); return; }
  const { drive } = runtime();
  res.setHeader("Cache-Control", "no-store");
  res.json({ accessToken: await drive.accessToken(), apiKey: env.GOOGLE_API_KEY, appId: env.GOOGLE_PROJECT_NUMBER, email: sess.email });
}
