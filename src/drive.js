// Google Drive: документи живуть тут, у базі лише індекс і посилання.
// Доступ від імені Татьяни: одна згода на сторінці /connect, refresh token зберігається
// зашифрованим у приватному сховищі (Redis), ніколи не в браузері й не в репозиторії.
// Область — drive (з 13.12.2026, за рішенням Сергія): журнал бачить увесь Диск секретаря, зокрема копії,
// створені іншими застосунками (конектором Google Drive у Claude, вручну). Раніше було drive.file.
import { OAuth2Client } from "google-auth-library";
import mammoth from "mammoth";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
export const MIME = {
  doc: "application/vnd.google-apps.document",
  folder: "application/vnd.google-apps.folder",
  sheet: "application/vnd.google-apps.spreadsheet",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export const DRIVE_FULL = "https://www.googleapis.com/auth/drive";
export const DRIVE_SCOPES = [DRIVE_FULL, "openid", "email"];

// getRefreshToken: async () => рядок або null, коли Диск ще не підключено.
export function createDrive({ clientId, clientSecret, getRefreshToken } = {}) {
  if (!clientId || !clientSecret) return null; // OAuth-клієнт ще не налаштовано
  const auth = new OAuth2Client(clientId, clientSecret);
  let ready = false;

  async function accessToken() {
    if (!ready) {
      const rt = await getRefreshToken();
      if (!rt) throw new Error("Google Диск ще не підключено: Татьяні треба один раз відкрити сторінку підключення (/connect) і дати згоду.");
      auth.setCredentials({ refresh_token: rt });
      ready = true;
    }
    return (await auth.getAccessToken()).token;
  }

  async function call(url, init = {}) {
    const token = await accessToken();
    const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
    if (!res.ok) {
      const err = new Error(`Drive ${res.status}: ${(await res.text()).slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    return res;
  }
  const fields = "id,name,mimeType,modifiedTime,webViewLink,parents,size";

  return {
    accessToken,
    async list(folderId, { query, pageToken } = {}) {
      const q = [`'${folderId.replace(/'/g, "")}' in parents`, "trashed = false"];
      if (query) q.push(`name contains '${query.replace(/['\\]/g, "")}'`);
      const url = `${API}/files?` + new URLSearchParams({
        q: q.join(" and "), fields: `nextPageToken,files(${fields})`, pageSize: "200",
        orderBy: "name", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
        ...(pageToken ? { pageToken } : {}),
      });
      return (await call(url)).json();
    },
    // Нова папка в «Моєму диску» Татьяни; файли в ній журнал бачить, бо створив їх сам.
    async createFolder(name, parentId) {
      const res = await call(`${API}/files?fields=${fields}&supportsAllDrives=true`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, mimeType: MIME.folder, ...(parentId ? { parents: [parentId] } : {}) }),
      });
      return res.json();
    },
    // Пошук по всьому Диску секретаря (повний доступ drive): за назвою, текстом, папкою, типом.
    async search({ name, fullText, folderId, mimeType, pageToken } = {}) {
      const esc = (v) => String(v).replace(/['\\]/g, "");
      const q = ["trashed = false"];
      if (name) q.push(`name contains '${esc(name)}'`);
      if (fullText) q.push(`fullText contains '${esc(fullText)}'`);
      if (folderId) q.push(`'${esc(folderId)}' in parents`);
      if (mimeType) q.push(`mimeType = '${esc(mimeType)}'`);
      const url = `${API}/files?` + new URLSearchParams({
        q: q.join(" and "), fields: `nextPageToken,files(${fields})`, pageSize: "100",
        orderBy: "modifiedTime desc", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
        ...(pageToken ? { pageToken } : {}),
      });
      return (await call(url)).json();
    },
    // Google Doc як .docx (для точкових правок тим самим кодом, що й для .docx).
    async exportDocx(fileId) {
      return Buffer.from(await (await call(`${API}/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(MIME.docx)}`)).arrayBuffer());
    },
    // Перейменувати або перемістити файл. Нічого не видаляє.
    async updateMeta(fileId, { name, addParent, removeParent } = {}) {
      const qs = new URLSearchParams({ fields, supportsAllDrives: "true", ...(addParent ? { addParents: addParent } : {}), ...(removeParent ? { removeParents: removeParent } : {}) });
      const res = await call(`${API}/files/${encodeURIComponent(fileId)}?${qs}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(name ? { name } : {}),
      });
      return res.json();
    },
    async meta(fileId) {
      return (await call(`${API}/files/${encodeURIComponent(fileId)}?fields=${fields}&supportsAllDrives=true`)).json();
    },
    // Повертає текст документа: Google Docs експортуємо в text/plain, .docx розбираємо mammoth.
    async readText(fileId) {
      const m = await this.meta(fileId);
      let text;
      if (m.mimeType === MIME.doc) {
        text = await (await call(`${API}/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`)).text();
      } else if (m.mimeType === MIME.docx) {
        const buf = Buffer.from(await (await call(`${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`)).arrayBuffer());
        text = (await mammoth.extractRawText({ buffer: buf })).value;
      } else if (m.mimeType?.startsWith("text/")) {
        text = await (await call(`${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`)).text();
      } else {
        throw new Error(`Формат ${m.mimeType} поки не читається. Підтримуються Google Docs, .docx і текст.`);
      }
      return { file: m, text };
    },
    // Вміст файлу як є (для точкових правок .docx).
    async download(fileId) {
      return Buffer.from(await (await call(`${API}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`)).arrayBuffer());
    },
    // Копія файлу в тій самій папці (для пробного запису).
    // convertTo: MIME Google-формату, щоб копія .docx/.xlsx стала Google Doc/Sheet (оригінал не змінюється).
    async copy(fileId, name, parentId, convertTo) {
      const res = await call(`${API}/files/${encodeURIComponent(fileId)}/copy?supportsAllDrives=true&fields=${fields}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...(name ? { name } : {}), ...(parentId ? { parents: [parentId] } : {}), ...(convertTo ? { mimeType: convertTo } : {}) }),
      });
      return res.json();
    },
    // Новий файл .docx у папці.
    async createDocx(folderId, name, buffer) {
      return multipart("POST", `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=${fields}`, { name, ...(folderId ? { parents: [folderId] } : {}), mimeType: MIME.docx }, buffer);
    },
    // Нова редакція наявного файлу. Drive зберігає попередні редакції, тож це можна відкотити.
    // Якщо файл — Google Doc, Drive конвертує .docx у нього (оформлення береться з шаблону).
    async replaceContent(fileId, buffer) {
      // keepRevisionForever: попередня редакція .docx не зникне через 30 днів (для Google Docs історія зберігається завжди).
      return multipart("PATCH", `${UPLOAD}/files/${encodeURIComponent(fileId)}?uploadType=multipart&supportsAllDrives=true&keepRevisionForever=true&fields=${fields}`, {}, buffer);
    },
    // Новий Google Doc з тексту (Drive конвертує text/plain).
    // Завантаження наявного документа з пристрою (запасний шлях без Google Picker).
    // .docx лишається .docx; .doc, .rtf, .odt, .pdf і текст Google перетворює на Google Doc, щоб журнал міг їх читати.
    async uploadFile(folderId, name, buffer, sourceMime) {
      const keep = sourceMime === MIME.docx || /\.docx$/i.test(name);
      const meta = { name, parents: [folderId], ...(keep ? { mimeType: MIME.docx } : { mimeType: MIME.doc }) };
      return multipart("POST", `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=${fields}`, meta, buffer, keep ? MIME.docx : (sourceMime || "application/octet-stream"));
    },
    // Нова Google Таблиця; rows — масив рядків, Drive конвертує CSV.
    async createSheet(folderId, name, rows = []) {
      const csv = rows.map((r) => r.map((c) => { const v = c == null ? "" : String(c); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(",")).join("\n");
      return multipart("POST", `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=${fields}`, { name, ...(folderId ? { parents: [folderId] } : {}), mimeType: MIME.sheet }, Buffer.from(csv || " ", "utf8"), "text/csv; charset=UTF-8");
    },
    // Google Таблиці (Sheets API, той самий доступ drive).
    async sheetInfo(id) {
      return (await call(`${SHEETS}/${encodeURIComponent(id)}?fields=properties.title,sheets.properties(sheetId,title,gridProperties(rowCount,columnCount))`)).json();
    },
    async sheetGet(id, range) {
      return (await call(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`)).json();
    },
    async sheetSet(id, range, values) {
      return (await call(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ range, majorDimension: "ROWS", values }),
      })).json();
    },
    async sheetAppend(id, range, values) {
      return (await call(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ majorDimension: "ROWS", values }),
      })).json();
    },
    async createDoc(folderId, name, text) {
      return multipart("POST", `${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=${fields}`, { name, ...(folderId ? { parents: [folderId] } : {}), mimeType: MIME.doc }, Buffer.from(text, "utf8"), "text/plain; charset=UTF-8");
    },
  };

  async function multipart(method, url, metadata, buffer, mediaType = MIME.docx) {
    const boundary = "kp" + Math.random().toString(16).slice(2);
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mediaType}\r\n\r\n`),
      buffer,
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    return (await call(url, { method, body, headers: { "Content-Type": `multipart/related; boundary=${boundary}` } })).json();
  }
}
