// Запасний шлях для кроку 1: журнал сам створює папку для нових документів,
// коли Google Picker не відкривається (телефон, вбудований браузер пошти, кілька акаунтів).
import { verify, cookie } from "../../src/secrets.js";
import { runtime } from "../../src/runtime.js";
import { createJournal } from "../../src/journal.js";

export default async function (req, res) {
  const sess = verify(cookie(req, "kp_sess"), process.env.SESSION_SECRET);
  if (!sess) { res.status(401).json({ error: "Сесія закінчилась. Відкрийте сторінку підключення ще раз." }); return; }
  if (req.method !== "POST") { res.status(405).end(); return; }
  const { store, drive } = runtime();
  const j = createJournal(store, { actor: sess.email });
  const cur = await j.settings();
  if (cur.driveFolderId && cur.driveFolderCreated) { res.json({ ok: true, folder: { id: cur.driveFolderId, name: cur.driveFolderName } }); return; }
  const f = await drive.createFolder("Журнал протоколів кафедри");
  await j.updateSettings({ driveFolderId: f.id, driveFolderName: f.name, driveFolderCreated: true, folders: { ...cur.folders, protocols: cur.folders?.protocols || f.id } });
  res.json({ ok: true, folder: { id: f.id, name: f.name, link: f.webViewLink } });
}
