// Запасний шлях для кроку 2, коли Google Picker не входить в акаунт (телефон, заблоковані сторонні cookies):
// Татьяна завантажує наявні протоколи з пристрою, журнал кладе копії в свою папку на її Диску
// («Журнал протоколів кафедри / Наявні документи») і бачить їх у межах тієї самої згоди drive.file.
import { verify, cookie } from "../../src/secrets.js";
import { runtime } from "../../src/runtime.js";
import { createJournal } from "../../src/journal.js";

const MAX = 4 * 1024 * 1024;
async function readRaw(req) {
  const parts = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX) throw Object.assign(new Error("too_big"), { code: 413 }); parts.push(c); }
  return Buffer.concat(parts);
}

export default async function (req, res) {
  const sess = verify(cookie(req, "kp_sess"), process.env.SESSION_SECRET);
  if (!sess) { res.status(401).json({ error: "Сесія закінчилась. Натисніть «Увійти через Google» ще раз." }); return; }
  if (req.method !== "POST") { res.status(405).end(); return; }
  let buf;
  try { buf = await readRaw(req); } catch (e) { res.status(e.code || 400).json({ error: "Файл більший за 4 МБ, його краще додати в Диск окремо." }); return; }
  if (!buf.length) { res.status(400).json({ error: "Порожній файл." }); return; }
  const name = decodeURIComponent(String(req.headers["x-file-name"] || "документ")).slice(0, 200);
  const type = String(req.headers["content-type"] || "application/octet-stream");
  const { store, drive } = runtime();
  const j = createJournal(store, { actor: sess.email });
  let cur = await j.settings();
  if (!cur.driveFolderId) {
    const f = await drive.createFolder("Журнал протоколів кафедри");
    await j.updateSettings({ driveFolderId: f.id, driveFolderName: f.name, driveFolderCreated: true, folders: { ...cur.folders, protocols: cur.folders?.protocols || f.id } });
    cur = await j.settings();
  }
  let archive = cur.uploadFolderId;
  if (!archive) {
    const f = await drive.createFolder("Наявні документи", cur.driveFolderId);
    archive = f.id;
    await j.updateSettings({ uploadFolderId: archive });
  }
  const file = await drive.uploadFile(archive, name, buf, type);
  await store.put("drive_selection", file.id, { name: file.name, mimeType: file.mimeType, parentId: archive, uploaded: true, selectedAt: new Date().toISOString() });
  const d = (await store.get("settings", "drive")) || {};
  await store.put("settings", "drive", { ...d, selectedCount: (await store.list("drive_selection")).length });
  res.json({ ok: true, file: { id: file.id, name: file.name } });
}
