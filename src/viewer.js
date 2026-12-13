// Інтерфейс перегляду: хто може входити і які дані він бачить.
// Вхід через Google (лише адреса акаунта, без доступу до Диска). Сесія — підписана кука kp_view.
import { COL } from "./journal.js";
import { MIME } from "./drive.js";
import { verify, cookie } from "./secrets.js";

const listOf = (v) => String(v || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);

// Власники: адреси з ALLOWED_EMAILS і VIEW_EMAILS (Vercel). Інші — з довідника доступу (access_set у чаті).
export async function viewRole(email, env, store) {
  const e = String(email || "").trim().toLowerCase();
  if (!e) return null;
  if (listOf(env.ALLOWED_EMAILS).includes(e) || listOf(env.VIEW_EMAILS).includes(e)) return "owner";
  const u = await store.get(COL.users, e).catch(() => null);
  return u?.role || null;
}

export async function viewSession(req, env, store) {
  const s = verify(cookie(req, "kp_view"), env.SESSION_SECRET);
  if (!s?.email) return null;
  const role = await viewRole(s.email, env, store);
  return role ? { email: s.email, role } : null;
}

const strip = ({ applied, appliedHistory, _applying, ...p }) => p;

export async function viewData(store, drive, me) {
  const names = ["protocols", "memos", "extracts", "documents", "tasks", "people"];
  const lists = await Promise.all(names.map((n) => store.list(COL[n]).catch(() => [])));
  const data = Object.fromEntries(names.map((n, i) => [n, lists[i]]));
  data.protocols = data.protocols.filter((p) => !p.deleted).map(strip);
  const audit = await store.list(COL.audit).catch(() => []);
  data.audit = audit.map(({ at, actor, tool, entity, entityId, summary }) => ({ at, actor, tool, entity, entityId, summary }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 500);
  const dr = await store.get(COL.settings, "drive").catch(() => null);
  data.drive = dr ? { connected: !!dr.connected, email: dr.email, connectedAt: dr.connectedAt, scope: dr.scope } : null;
  data.users = me.role === "owner" ? await store.list(COL.users).catch(() => []) : [];
  data.me = me;
  // Реєстри в Google Таблицях на Диску секретаря (лише назви й посилання).
  data.sheets = [];
  if (dr?.connected) {
    try {
      const r = await drive.search({ mimeType: MIME.sheet });
      data.sheets = (r.files || []).slice(0, 100).map((f) => ({ name: f.name, url: f.webViewLink, modifiedTime: f.modifiedTime }));
    } catch (e) { data.sheetsError = "Не вдалося прочитати список таблиць з Диска."; console.error("view sheets", e.status || "", e.message); }
  }
  return data;
}
