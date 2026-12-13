// Сценарії Татьяни через справжній MCP-клієнт, зі сховищем у пам'яті і фальшивим Drive.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import mammoth from "mammoth";
import { buildServer } from "../src/tools.js";
import { createMemoryStore } from "../src/store/memory.js";

function fakeDrive() {
  const files = new Map();
  let n = 0;
  const mk = (name, buffer, mimeType) => { const id = `f${++n}`; const f = { id, name, mimeType, webViewLink: `https://drive.example/${id}`, buffer, revisions: [] }; files.set(id, f); return f; };
  return {
    files,
    async createDocx(folder, name, buffer) { return mk(name, buffer, "docx"); },
    async createDoc(folder, name, text) { return mk(name, Buffer.from(text), "doc"); },
    async replaceContent(id, buffer) { const f = files.get(id); f.revisions.push(f.buffer); f.buffer = buffer; return f; },
    async list() { return { files: [...files.values()].map(({ buffer, revisions, ...f }) => f) }; },
    async readText(id) { const f = files.get(id); return { file: f, text: (await mammoth.extractRawText({ buffer: f.buffer })).value }; },
  };
}

async function connect(drive) {
  const server = buildServer({ store: createMemoryStore(), drive, actor: "Тетяна" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content[0].text;
    if (r.isError) return { error: text };
    try { return JSON.parse(text); } catch { return text; }
  };
  return { client, call };
}

test("журнал: створення, нумерація, перенесення, прев'ю, запис усіх, відкат", async () => {
  const drive = fakeDrive();
  const { client, call } = await connect(drive);
  const tools = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(tools.length >= 30, `інструментів: ${tools.length}`);

  await call("settings_update", { department: "Кафедра психології", chair: "Голова К.", secretary: "Секретар С.", driveFolderId: "root" });
  const p1 = await call("protocol_create", { date: "2025-09-03", items: [{ title: "Затвердження плану роботи" }, { title: "Різне" }] });
  const p2 = await call("protocol_create", { date: "15.10.2025", items: [{ title: "Атестація аспірантів" }] });
  assert.equal(p1.label, "№ 1 від 03.09.2025");
  assert.equal(p2.label, "№ 2 від 15.10.2025");
  assert.equal(p1.year, "2025"); // календарний рік за замовчуванням

  const dup = await call("protocol_create", { date: "2025-10-20", number: 2 });
  assert.match(dup.error, /вже є протокол № 2/);

  // Режим «одразу»: записати всі чернетки після «так».
  const pending = await call("changes_pending");
  assert.equal(pending.length, 2);
  const applied = await call("changes_apply", { all: true, confirmed: true });
  assert.equal(applied.written.length, 2);
  assert.equal((await call("changes_pending")).length, 0);

  // Перенесення питання «Різне» з № 1 до № 2.
  const full1 = await call("protocol_get", { protocolId: p1.protocolId });
  const riznе = full1.items.find((x) => x.title === "Різне");
  await call("items_move", { from: { protocolId: p1.protocolId }, itemIds: [riznе.id], to: { year: "2025", number: 2 } });
  const full2 = await call("protocol_get", { protocolId: p2.protocolId });
  assert.deepEqual(full2.items.map((x) => x.title), ["Атестація аспірантів", "Різне"]);

  // Режим «з прев'ю».
  const prev = await call("changes_preview", { protocolId: p2.protocolId });
  assert.match(prev.diff, /\+ 2\. Різне/);
  const noConfirm = await call("changes_apply", { protocolId: p2.protocolId });
  assert.ok(noConfirm.error, "без confirmed не записує");
  await call("changes_apply", { protocolIds: [p1.protocolId, p2.protocolId], confirmed: true });
  const fileId = (await call("protocol_get", { protocolId: p2.protocolId })).driveFileId;
  const text = (await drive.readText(fileId)).text;
  assert.match(text, /ПРОТОКОЛ № 2 від 15\.10\.2025/);
  assert.match(text, /УХВАЛИЛИ/);
  assert.equal(drive.files.get(fileId).revisions.length, 1, "попередня редакція збережена");

  // Відкат до попередньої редакції.
  const rb = await call("changes_rollback", { protocolId: p2.protocolId });
  assert.equal(rb.items, 1);
  assert.equal(rb.draft, true);

  const hist = await call("history_list", {});
  assert.ok(hist.every((h) => h.actor === "Тетяна"));
  assert.ok(hist.some((h) => h.tool === "items_move"));
});

test("доповідна, витяг без протоколу, перевірка, завдання, доступ", async () => {
  const drive = fakeDrive();
  const { call } = await connect(drive);
  await call("settings_update", { driveFolderId: "root" });
  const p1 = await call("protocol_create", { date: "2024-09-02", items: [{ title: "Розподіл обов'язків" }] });
  await call("protocol_create", { date: "2024-11-10", number: 3 });

  const memo = await call("memo_register", { title: "Доповідна до ректора", items: [
    { text: "Обговорення результатів сесії", year: "2024", expectedProtocolNumber: 1 },
    { text: "Розподіл обов'язків", year: "2024", expectedProtocolNumber: 1 },
  ] });
  const cov = await call("memo_coverage", { memoId: memo.memoId });
  assert.equal(cov[0].items[0].candidates[0].protocol, "№ 1 від 02.09.2024");
  const full = await call("protocol_get", { protocolId: p1.protocolId });
  await call("memo_link_item", { memoItemId: memo.items[1].memoItemId, protocolId: p1.protocolId, itemId: full.items[0].id });
  await call("item_add", { protocolId: p1.protocolId, position: 1, item: { title: "Обговорення результатів сесії", memoItemId: memo.items[0].memoItemId } });
  const cov2 = await call("memo_coverage", { memoId: memo.memoId });
  assert.deepEqual(cov2[0].items.map((x) => x.status), ["added", "covered"]);

  const ex = await call("extract_register", { protocolNumber: 2, date: "2024-10-01", item: { title: "Розподіл навчального навантаження", decided: "Затвердити розподіл." } });
  assert.equal(ex.hasProtocol, false);
  const problems = await call("journal_check", { year: "2024" });
  assert.ok(problems.some((x) => x.kind === "extract_without_protocol"));
  assert.ok(problems.some((x) => x.kind === "gap"));
  const fromEx = await call("protocol_from_extract", { extractId: ex.extractId });
  assert.equal(fromEx.label, "№ 2 від 01.10.2024");
  assert.equal(fromEx.origin, "from_extract");
  assert.equal((await call("extracts_list", { withoutProtocol: true })).length, 0);

  await call("changes_apply", { all: true, confirmed: true });
  const ext = await call("extract_make", { protocolId: fromEx.protocolId, itemId: (await call("protocol_get", { protocolId: fromEx.protocolId })).items[0].id, confirmed: true });
  assert.match(ext.file, /^Витяг з протоколу № 2 від 01\.10\.2024/);

  const up = await call("drive_upload", { name: "Лист деканату", kind: "incoming", text: "Текст листа" });
  assert.ok(up.fileId);
  assert.equal((await call("documents_list", { kind: "incoming" })).length, 1);

  const t = await call("task_create", { title: "Дописати питання з доповідної", due: "2026-12-20" });
  assert.equal((await call("task_list")).length, 1);
  await call("task_close", { taskId: t.id, result: "Готово" });
  assert.equal((await call("task_list")).length, 0);

  await call("access_set", { email: "Owner@Example.com", role: "owner" });
  await call("access_set", { email: "viewer@example.com", role: "viewer" });
  const last = await call("access_remove", { email: "owner@example.com" });
  assert.match(last.error, /останнього власника/);
});

test("довідник людей і профіль стилю потрапляють у документ", async () => {
  const drive = fakeDrive();
  const { call } = await connect(drive);
  await call("settings_update", { driveFolderId: "root" });
  await call("person_upsert", { fullName: "Петренко Олена Іванівна", position: "завідувач кафедри", roles: ["head", "member"] });
  await call("person_upsert", { fullName: "Сидоренко Ігор Петрович", roles: ["secretary", "member"] });
  await call("person_upsert", { fullName: "Мельник Анна Сергіївна", roles: ["member"] });
  const second = await call("person_upsert", { fullName: "Інша Людина", roles: ["head"] });
  assert.match(second.error, /уже має/);
  await call("style_save", { dateFormat: "d MMMM yyyy р.", decidedLabel: "ВИРІШИЛИ:", signatureLines: ["Завідувач кафедри ________ {chair}", "Секретар ________ {secretary}"], learnedFrom: ["f-old-1"] });

  const p = await call("protocol_create", { date: "2026-12-03", presentAllMembers: true, absent: ["Мельник А. С."], items: [{ title: "Звіт", decided: "Взяти до відома.", votes: { for: 2, against: 0, abstained: 0 } }] });
  const full = await call("protocol_get", { protocolId: p.protocolId });
  assert.equal(full.chair, "Петренко О. І.");
  assert.equal(full.secretary, "Сидоренко І. П.");
  assert.deepEqual(full.attendees.present, ["Петренко О. І.", "Сидоренко І. П."]);

  const prev = await call("changes_preview", { protocolId: p.protocolId });
  assert.match(prev.text, /від 3 грудня 2026 р\./);
  assert.match(prev.text, /ВИРІШИЛИ: Взяти до відома\./);
  await call("changes_apply", { protocolId: p.protocolId, confirmed: true });
  const text = (await drive.readText(full.driveFileId ?? (await call("protocol_get", { protocolId: p.protocolId })).driveFileId)).text;
  assert.match(text, /Завідувач кафедри ________ Петренко О\. І\./);
});

test("рік нумерації: календарний за замовчуванням, навчальний за налаштуванням", async () => {
  const { academicYearOf } = await import("../src/journal.js");
  assert.equal(academicYearOf("2026-01-06", 1), "2026");
  assert.equal(academicYearOf("2025-12-30", 1), "2025");
  assert.equal(academicYearOf("2025-09-03", 9), "2025/2026");
  assert.equal(academicYearOf("2026-01-06", 9), "2025/2026");
});

test("старі налаштування з навчальним роком переходять на календарний", async () => {
  const { createJournal } = await import("../src/journal.js");
  const { createMemoryStore } = await import("../src/store/memory.js");
  const store = createMemoryStore();
  await store.put("settings", "main", { department: "Кафедра", yearStartMonth: 9 });
  const j = createJournal(store, { actor: "test" });
  const p = await j.create({ date: "2026-01-13", items: [] });
  assert.equal((p.protocol || p).year, "2026");
});

test("мітки навчального року переходять на календарний, номери не змінюються", async () => {
  const { createJournal } = await import("../src/journal.js");
  const { createMemoryStore } = await import("../src/store/memory.js");
  const store = createMemoryStore();
  await store.put("settings", "main", { yearStartMonth: 9 });
  await store.put("protocols", "a", { id: "a", year: "2025/2026", number: 1, suffix: "", date: "2026-01-06", items: [], dirty: true, pendingSince: "x" });
  await store.put("protocols", "b", { id: "b", year: "2025/2026", number: 7, suffix: "", date: "2026-03-17", items: [], dirty: false, applied: { year: "2025/2026", number: 7 } });
  await store.put("protocols", "c", { id: "c", year: "2025", number: 12, suffix: "", date: "2025-08-16", items: [], dirty: false });
  await store.put("protocols", "d", { id: "d", year: "2024/2025", number: 1, suffix: ".1", date: "2024-09-06", items: [], dirty: false });
  await store.put("protocols", "e", { id: "e", year: "2026", number: 9, suffix: "", date: "2026-04-01", items: [], dirty: false });
  await store.put("protocols", "f", { id: "f", year: "2025/2026", number: 9, suffix: "", date: "2026-04-09", items: [], dirty: false });
  const j = createJournal(store, { actor: "test" });
  const r = await j.migrateYearLabels();
  assert.deepEqual(r.changed.sort(), ["a", "b"]);
  assert.deepEqual(r.skipped, ["f"]); // у 2026 році вже є № 9
  assert.equal((await store.get("protocols", "f")).year, "2025/2026");
  const a = await store.get("protocols", "a"), b = await store.get("protocols", "b"), d = await store.get("protocols", "d");
  assert.equal(a.year, "2026"); assert.equal(a.number, 1); assert.equal(a.dirty, true); assert.equal(a.pendingSince, "x");
  assert.equal(b.year, "2026"); assert.equal(b.applied.year, "2026"); assert.equal(b.dirty, false);
  assert.equal(d.year, "2024/2025");
  assert.deepEqual(await j.migrateYearLabels(), { changed: [], skipped: [] });
});

test("прямі правки будь-якого документа: пошук, прев'ю, пробна копія, запис; нічого не видаляється", async () => {
  const { Document, Packer, Paragraph, TextRun } = await import("docx");
  const mkDoc = async (lines) => Packer.toBuffer(new Document({ sections: [{ children: lines.map((t) => new Paragraph({ children: [new TextRun(t)] })) }] }));
  const drive = fakeDrive();
  const files = drive.files;
  let n = 100;
  Object.assign(drive, {
    async meta(id) { const f = files.get(id); if (!f) { const e = new Error("Drive 404"); e.status = 404; throw e; } return { id, name: f.name, mimeType: f.mimeType === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : f.mimeType, webViewLink: f.webViewLink, parents: f.parents || ["root"] }; },
    async download(id) { return files.get(id).buffer; },
    async exportDocx(id) { return files.get(id).buffer; },
    async createFolder(name) { const id = `fold${++n}`; files.set(id, { id, name, mimeType: "application/vnd.google-apps.folder", buffer: Buffer.alloc(0), revisions: [] }); return { id, name }; },
    async copy(id, name, parent) { const src = files.get(id); const cid = `c${++n}`; files.set(cid, { ...src, id: cid, name, parents: [parent], revisions: [] }); return { id: cid, name, webViewLink: `https://drive.example/${cid}` }; },
    async search({ name }) { return { files: [...files.values()].filter((f) => !name || f.name.includes(name)).map(({ buffer, revisions, ...f }) => f) }; },
    async updateMeta(id, { name, addParent }) { const f = files.get(id); if (name) f.name = name; if (addParent) f.parents = [addParent]; return f; },
  });
  const { call } = await connect(drive);
  await call("settings_update", { driveFolderId: "root" });
  const buf = await mkDoc(["ПРОТОКОЛ № 20", "Присутні: Петренко О.", "УХВАЛИЛИ: затвердити плян."]);
  files.set("x1", { id: "x1", name: "Протокол 20 (копія)", mimeType: "docx", webViewLink: "https://drive.example/x1", buffer: buf, revisions: [] });
  files.set("g1", { id: "g1", name: "Протокол 21", mimeType: "application/vnd.google-apps.document", webViewLink: "https://drive.example/g1", buffer: buf, revisions: [] });

  const found = await call("drive_search", { name: "Протокол 20" });
  assert.equal(found.files[0].id, "x1");
  const paras = await call("doc_paragraphs", { fileId: "x1" });
  assert.equal(paras.paragraphs[2].text, "УХВАЛИЛИ: затвердити плян.");
  const ops = [{ replaceIn: 2, from: "плян", to: "план", anchor: "УХВАЛИЛИ" }];
  const pre = await call("doc_edit", { fileId: "x1", ops, mode: "preview" });
  assert.equal(pre.changes[0].text, "УХВАЛИЛИ: затвердити план.");
  assert.equal(files.get("x1").revisions.length, 0);
  assert.match((await call("doc_edit", { fileId: "x1", ops, mode: "write", confirmed: true })).error, /пробна копія/);
  assert.match((await call("doc_edit", { fileId: "x1", ops, mode: "test_copy" })).error, /confirmed/);
  const t = await call("doc_edit", { fileId: "x1", ops, mode: "test_copy", confirmed: true });
  assert.equal(files.get("x1").revisions.length, 0, "оригінал не змінено");
  assert.match(files.get(t.testCopy.fileId).name, /^ТЕСТ — /);
  const w = await call("doc_edit", { fileId: "x1", ops, mode: "write", confirmed: true });
  assert.equal(w.written, true);
  assert.equal(files.get("x1").revisions.length, 1, "попередня редакція в історії");
  assert.match((await drive.readText("x1")).text, /затвердити план\./);
  assert.match((await drive.readText("x1")).text, /Присутні: Петренко О\./);

  const g = await call("doc_paragraphs", { fileId: "g1" });
  assert.equal(g.format, "Google Docs");
  assert.ok(g.note);
  assert.match((await call("doc_paragraphs", { fileId: "nope" })).error, /не бачить/);
  const mv = await call("drive_file_update", { fileId: "g1", name: "Протокол 21 2026", confirmed: true });
  assert.equal(mv.name, "Протокол 21 2026");
  assert.ok(files.has("x1") && files.has("g1"), "файли не видалено");
});

test("папки, файли, копії й Google Таблиці-реєстри: прев'ю, запис після «так», .xlsx через копію", async () => {
  const drive = fakeDrive();
  const SHEET = "application/vnd.google-apps.spreadsheet", XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const files = drive.files;
  let n = 200;
  const grid = [["№", "Дата", "Тема"], ["1", "12.01.2026", "Звіт"]];
  files.set("s1", { id: "s1", name: "Реєстр", mimeType: SHEET, webViewLink: "https://drive.example/s1", parents: ["root"] });
  files.set("x1", { id: "x1", name: "Старий реєстр.xlsx", mimeType: XLSX, webViewLink: "https://drive.example/x1", parents: ["root"] });
  const calls = [];
  Object.assign(drive, {
    async meta(id) { const f = files.get(id); return { id, name: f.name, mimeType: f.mimeType, webViewLink: f.webViewLink, parents: f.parents }; },
    async createFolder(name, parentId) { const id = `fold${++n}`; files.set(id, { id, name, mimeType: "application/vnd.google-apps.folder", parents: [parentId || "root"] }); return { id, name }; },
    async createSheet(folderId, name, rows) { const id = `sh${++n}`; files.set(id, { id, name, mimeType: SHEET, rows }); return { id, name, mimeType: SHEET }; },
    async copy(id, name, parentId, convertTo) { const f = files.get(id); const cid = `c${++n}`; files.set(cid, { ...f, id: cid, name, mimeType: convertTo || f.mimeType }); return { id: cid, name, mimeType: convertTo || f.mimeType }; },
    async sheetInfo() { return { sheets: [{ properties: { title: "Аркуш1", gridProperties: { rowCount: 1000, columnCount: 26 } } }] }; },
    async sheetGet(id, range) { calls.push(["get", range]); return { range, values: range.includes("B2") ? [["12.01.2026"]] : grid }; },
    async sheetSet(id, range, values) { calls.push(["set", range, values]); return { updatedRange: range, updatedCells: 1 }; },
    async sheetAppend(id, range, values) { calls.push(["append", range, values]); return { updates: { updatedRange: "Аркуш1!A3:C3", updatedRows: 1 } }; },
  });
  const { call } = await connect(drive);
  const folder = await call("drive_create_folder", { name: "Реєстри 2026" });
  assert.ok(folder.folderId);
  const sh = await call("drive_create_file", { name: "Новий реєстр", kind: "google_sheet", folderId: folder.folderId, rows: [["№", "Дата"]] });
  assert.equal(sh.mimeType, SHEET);
  const r = await call("sheet_read", { fileId: "s1" });
  assert.equal(r.sheets[0].title, "Аркуш1");
  assert.equal(r.values[1][2], "Звіт");
  const x = await call("sheet_read", { fileId: "x1" });
  assert.match(x.error, /drive_copy/);
  const conv = await call("drive_copy", { fileId: "x1", convertToGoogle: true });
  assert.equal(conv.mimeType, SHEET);
  const pv = await call("sheet_update", { fileId: "s1", range: "Аркуш1!B2", values: [["13.01.2026"]], mode: "preview" });
  assert.equal(pv.written, false);
  assert.equal(pv.changes[0].before, "12.01.2026");
  assert.ok(!calls.some((c) => c[0] === "set"));
  const no = await call("sheet_update", { fileId: "s1", range: "Аркуш1!B2", values: [["13.01.2026"]], mode: "write" });
  assert.match(no.error, /confirmed/);
  const ok = await call("sheet_update", { fileId: "s1", range: "Аркуш1!B2", values: [["13.01.2026"]], mode: "write", confirmed: true });
  assert.equal(ok.written, true);
  const ap = await call("sheet_append", { fileId: "s1", range: "Аркуш1", rows: [["2", "20.01.2026", "План"]], mode: "write", confirmed: true });
  assert.equal(ap.updatedRows, 1);
  assert.equal(files.has("x1") && files.has("s1"), true);
});

test("інтерфейс перегляду: вхід лише для дозволених адрес, без токенів і повних історій", async () => {
  const { viewRole, viewData } = await import("../src/viewer.js");
  const store = createMemoryStore();
  const env = { ALLOWED_EMAILS: "a@x.com", VIEW_EMAILS: "b@x.com" };
  assert.equal(await viewRole("A@x.com", env, store), "owner");
  assert.equal(await viewRole("b@x.com", env, store), "owner");
  assert.equal(await viewRole("c@x.com", env, store), null);
  await store.put("users", "c@x.com", { email: "c@x.com", role: "viewer" });
  assert.equal(await viewRole("c@x.com", env, store), "viewer");
  await store.put("protocols", "p1", { number: 1, date: "2026-01-12", items: [], applied: { big: 1 }, appliedHistory: [1] });
  await store.put("audit", "a1", { at: "2026-01-12T10:00:00Z", actor: "Т", summary: "s", changes: { x: 1 } });
  await store.put("settings", "drive", { connected: true, email: "a@x.com", scope: "drive" });
  const drive = { async search() { return { files: [{ name: "Реєстр", webViewLink: "https://docs.google.com/x", modifiedTime: "2026-01-01" }] }; } };
  const d = await viewData(store, drive, { email: "c@x.com", role: "viewer" });
  assert.equal(d.protocols[0].applied, undefined);
  assert.equal(d.audit[0].changes, undefined);
  assert.deepEqual(d.users, []);
  assert.equal(d.sheets[0].name, "Реєстр");
  assert.equal(JSON.stringify(d).includes("refresh"), false);
});
