// Зберігає вибір у Picker: папку для нових документів і наявні файли, до яких Татьяна дала доступ.
import { verify, cookie } from "../../src/secrets.js";
import { runtime } from "../../src/runtime.js";
import { createJournal } from "../../src/journal.js";

export default async function (req, res) {
  const sess = verify(cookie(req, "kp_sess"), process.env.SESSION_SECRET);
  if (!sess) { res.status(401).json({ error: "Сесія закінчилась." }); return; }
  if (req.method !== "POST") { res.status(405).end(); return; }
  const { folder, files = [] } = req.body || {};
  const { store } = runtime();
  const j = createJournal(store, { actor: sess.email });
  if (folder?.id) {
    const cur = await j.settings();
    await j.updateSettings({ driveFolderId: folder.id, folders: { ...cur.folders, protocols: cur.folders?.protocols || folder.id } });
  }
  for (const f of files.slice(0, 500)) {
    await store.put("drive_selection", f.id, { name: String(f.name || "").slice(0, 300), mimeType: f.mimeType, parentId: f.parentId ?? null, selectedAt: new Date().toISOString() });
  }
  const drive = (await store.get("settings", "drive")) || {};
  await store.put("settings", "drive", { ...drive, selectedCount: (await store.list("drive_selection")).length });
  res.json({ ok: true, files: files.length });
}
