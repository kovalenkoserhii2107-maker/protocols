// MCP-інструменти журналу протоколів. Описи написані для Claude в чаті Татьяни.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createJournal, JournalError, protocolLabel, uaDate } from "./journal.js";
import { protocolDocx, extractDocx, fileName } from "./docgen.js";
import { protocolText, lineDiff } from "./preview.js";
import { loadDocx, paragraphs, editDocx, DocxEditError } from "./docxedit.js";
import { MIME } from "./drive.js";

export const INSTRUCTIONS = `
Ти ведеш журнал протоколів засідань кафедри для секретаря кафедри. Документи (протоколи, витяги, доповідні) лежать у Google Drive — це джерело правди. Сервер зберігає індекс: номер, дату, навчальний рік, порядок денний і посилання на файл.

Правила роботи:
1. Будь-яка зміна протоколу (create/update/item_*/items_move/protocol_from_extract) спершу змінює лише індекс: протокол стає чернеткою. Далі два режими:
   а) Секретар просить показати, що вийшло, — виклич changes_preview, покажи «було / стане» і запиши в Drive (changes_apply) після її підтвердження.
   б) Інакше без прев'ю запропонуй одним питанням записати всі правки одразу (перелічи протоколи з changes_pending) і після її «так» виклич changes_apply з all=true.
   Без її «так» у Drive нічого не записуй. Кожен запис зберігає попередню редакцію в історії версій Drive і в журналі змін, тож його можна відкотити (changes_rollback).
   Імпортовані протоколи (origin=imported) — підписані документи: changes_apply їх не перезаписує. Їх правиш прямо в документі (див. п. 11).
2. Нумерація протоколів — в межах календарного року, з січня (рік «2026»). Номери наявних протоколів, зокрема до 2026 року, не змінюй: бери номер точно так, як він стоїть у документі. Не перенумеровуй наявні протоколи. Якщо треба вставити протокол між наявними, запропонуй літерний індекс (наприклад 5а) і спитай.
3. Старі документи індексуй так: drive_list → drive_read → protocol_create з origin="imported" і driveFileId. Такий протокол одразу позначається як записаний у Drive (не чернетка).
4. Звірка з доповідною: drive_read доповідної → memo_register з переліком питань → memo_coverage → для кожного питання або memo_link_item (воно вже є в протоколі), або item_add з memoItemId (його треба дописати). Перед дописуванням покажи секретарю список.
5. Якщо є витяг, а протоколу немає — extract_register, потім protocol_from_extract. Решту питань того засідання уточни в секретаря, не вигадуй.
6. Не вигадуй присутніх, результати голосування чи рішення. Якщо їх немає в джерелі — спитай.
7. Документ, який секретар надіслала в чат, додай через drive_upload у потрібну папку і зареєструй.
8. Стиль: перед першим новим протоколом прочитай style_get. Якщо профіль порожній (learnedFrom = []), спершу вивчи наявні протоколи (style_learn), і пиши нові формулювання так само, як у phrasebook.
9. Людей (голова, секретар, члени кафедри, доповідачі) бери з довідника people_list, а не шукай щоразу. Нову людину додай через person_upsert після підтвердження секретаря.
10. Доручення секретаря, які не можна виконати одразу, записуй через task_create.
11. Прямі правки документів. Журнал має доступ до всього Диску секретаря. Будь-який документ (.docx або Google Docs) — протокол, копію, витяг, доповідну — можна знайти (drive_search), прочитати (drive_read, doc_paragraphs) і точково виправити (doc_edit): вставити абзац з оформленням сусіднього (like) або замінити фрагмент тексту (replaceIn). Порядок завжди такий: doc_edit mode=preview → показати секретарю «було / стане» → після «так» mode=test_copy → вона дивиться копію → після «так» mode=write з тими самими ops. Пробні копії лежать у папці «Тестові копії журналу», їх можна видалити вручну. Нічого не видаляй. Журнал тепер лише список протоколів: зміст правиться в самому документі; якщо після правки змінилися номер, дата чи файл, онови запис у журналі через protocol_update.
12. Усе інше на Диску. Папки: drive_create_folder; нові файли (Google Doc, .docx, Google Таблиця): drive_create_file; копії й перетворення .docx/.xlsx на Google-формат: drive_copy; перейменування й перенесення: drive_file_update. Реєстри в Google Таблицях: sheet_read, sheet_update і sheet_append — спершу mode=preview і показати секретарю, після її «так» mode=write. Видаляти файли журнал не вміє; якщо щось треба прибрати, скажи секретарю, що це вона робить сама в Google Диску.
`.trim();

const ro = { readOnlyHint: true, openWorldHint: false };
const rw = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const protocolRef = {
  protocolId: z.string().optional().describe("Ідентифікатор протоколу (pr_…). Або вкажіть year + number."),
  year: z.string().optional().describe("Рік нумерації протоколів, напр. «2026» (кафедра нумерує з січня)."),
  number: z.number().int().optional().describe("Номер протоколу в межах року."),
  suffix: z.string().optional().describe("Літерний індекс номера, напр. «а» для 5а."),
};
const pickRef = (a) => ({ protocolId: a.protocolId, year: a.year, number: a.number, suffix: a.suffix });

const votes = z.object({ for: z.number().int(), against: z.number().int(), abstained: z.number().int() })
  .describe("Результати голосування.");
const item = z.object({
  title: z.string().describe("Назва питання порядку денного."),
  heard: z.string().optional().describe("СЛУХАЛИ: хто доповідав і суть."),
  spoke: z.string().optional().describe("ВИСТУПИЛИ."),
  decided: z.string().optional().describe("УХВАЛИЛИ: текст рішення."),
  votes: votes.optional(),
  memoItemId: z.string().optional().describe("Якщо питання дописується за доповідною — ідентифікатор питання доповідної (mi_…)."),
});

const shortProtocol = (p) => ({
  protocolId: p.id, label: protocolLabel(p), year: p.year, date: p.date, status: p.status,
  origin: p.origin, items: p.items.length, draft: !!p.dirty, driveUrl: p.driveUrl ?? null,
});

const ok = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: e instanceof JournalError ? e.message : `Помилка: ${e.message}` }] });

export function buildServer({ store, drive, actor }) {
  const j = createJournal(store, { actor });
  const server = new McpServer({ name: "kafedra-protokoly", version: "0.1.0" }, { instructions: INSTRUCTIONS });
  let migrated;
  const tool = (name, cfg, fn) => server.registerTool(name, cfg, async (args) => {
    migrated ??= j.migrateYearLabels().catch(() => { migrated = undefined; });
    await migrated;
    try { return ok(await fn(args ?? {})); } catch (e) {
      // Помилки Drive пишемо в журнал функцій Vercel (без токенів), інакше їх не видно.
      if (e?.status) console.error(`tool ${name}: Drive ${e.status}`, args?.fileId || args?.protocolId || args?.id || "");
      return fail(e);
    }
  });
  // Зі старою згодою drive.file журнал бачив лише свої файли; з повним доступом 404 означає видалений або чужий файл.
  const NO_ACCESS = "Журнал не бачить цей файл (Drive 404). Якщо секретар ще не підключила повний доступ до Диска, журнал бачить лише свої файли: їй треба відкрити сторінку підключення (protocols-murex.vercel.app/connect), натиснути «Увійти через Google» і дозволити доступ до Диска (крок 3 з адресою для Claude не натискати), а потім повторити дію. Якщо повний доступ уже є, файл видалено, він у кошику або належить іншому акаунту Google: звір driveFileId протоколу з файлом на Диску і за потреби виправ через protocol_update.";
  const withAccess = async (fn) => { try { return await fn(); } catch (e) { if (e?.status === 404) throw new JournalError(NO_ACCESS); throw e; } };
  const needDrive = () => { if (!drive) throw new JournalError("Google Drive ще не підключено до сервера (див. README, «Доступ до Drive»)."); return drive; };

  // ---------- Журнал: читання ----------
  tool("journal_list", {
    title: "Журнал протоколів",
    description: "Перелік протоколів з номерами й датами. Фільтри: рік, період, статус, походження. Позначка draft=true — є правки, ще не записані в Drive.",
    inputSchema: {
      year: z.string().optional(), from: z.string().optional().describe("Дата від (РРРР-ММ-ДД)"), to: z.string().optional(),
      status: z.enum(["draft", "final"]).optional(), origin: z.enum(["imported", "created", "from_extract"]).optional(),
    },
    annotations: ro,
  }, async (a) => (await j.list(a)).map(shortProtocol));

  tool("protocol_get", {
    title: "Протокол повністю",
    description: "Повні дані протоколу: присутні, порядок денний з ідентифікаторами питань (it_…), рішення, посилання на файл у Drive.",
    inputSchema: protocolRef, annotations: ro,
  }, (a) => j.get(pickRef(a)));

  tool("items_search", {
    title: "Пошук питань",
    description: "Шукає текст у питаннях усіх протоколів (назва, слухали, виступили, ухвалили). Корисно, щоб перевірити, чи питання вже десь розглядалося.",
    inputSchema: { query: z.string(), year: z.string().optional() }, annotations: ro,
  }, (a) => j.search(a.query, a));

  tool("journal_check", {
    title: "Перевірка журналу",
    description: "Шукає проблеми: пропущені й повторені номери, порушений порядок дат, протоколи без питань чи підписів, витяги без протоколу.",
    inputSchema: { year: z.string().optional() }, annotations: ro,
  }, (a) => j.check(a.year));

  tool("history_list", {
    title: "Журнал змін",
    description: "Хто, коли і що змінив. Можна відфільтрувати за об'єктом (протокол, доповідна, завдання).",
    inputSchema: { entityId: z.string().optional(), limit: z.number().int().max(200).optional() }, annotations: ro,
  }, (a) => j.history(a));

  // ---------- Протоколи: зміни (чернетка) ----------
  tool("protocol_create", {
    title: "Новий протокол",
    description: "Додає протокол у журнал. Без number бере наступний вільний номер року (нумерація з січня). Для індексації наявного файлу з Drive передайте origin=\"imported\" і driveFileId — тоді протокол не стає чернеткою. Інакше після створення покажіть changes_preview і запишіть у Drive лише після підтвердження.",
    inputSchema: {
      date: z.string().describe("Дата засідання, РРРР-ММ-ДД або ДД.ММ.РРРР"),
      year: z.string().optional(), number: z.number().int().optional(), suffix: z.string().optional(),
      title: z.string().optional().describe("Напр. «засідання кафедри загальної психології»"),
      present: z.array(z.string()).optional(), absent: z.array(z.string()).optional(), invited: z.array(z.string()).optional(),
      chair: z.string().optional().describe("Без нього — голова з довідника людей (роль head)"),
      secretary: z.string().optional().describe("Без нього — секретар з довідника (роль secretary)"),
      presentAllMembers: z.boolean().optional().describe("Присутні — усі члени кафедри з довідника, крім absent"),
      items: z.array(item).optional(),
      origin: z.enum(["imported", "created"]).optional(),
      driveFileId: z.string().optional(), driveUrl: z.string().optional(),
      status: z.enum(["draft", "final"]).optional(),
    },
    annotations: rw,
  }, async (a) => {
    const p = await j.create(a);
    if (a.origin === "imported" && a.driveFileId) return shortProtocol(await j.markIndexed(p.id, a.driveFileId, a.driveUrl));
    return shortProtocol(p);
  });

  tool("protocol_update", {
    title: "Змінити реквізити протоколу",
    description: "Змінює дату, номер, назву, присутніх, голову, секретаря, статус. Номер перевіряється на зайнятість.",
    inputSchema: {
      ...protocolRef,
      set: z.object({
        date: z.string().optional(), number: z.number().int().optional(), suffix: z.string().optional(), newYear: z.string().optional(),
        title: z.string().optional(), present: z.array(z.string()).optional(), absent: z.array(z.string()).optional(), invited: z.array(z.string()).optional(),
        chair: z.string().optional(), secretary: z.string().optional(), status: z.enum(["draft", "final"]).optional(), notes: z.string().optional(),
      }),
    },
    annotations: rw,
  }, async (a) => shortProtocol(await j.update(pickRef(a), { ...a.set, year: a.set.newYear })));

  tool("item_add", {
    title: "Додати питання",
    description: "Додає питання в порядок денний протоколу, зокрема в старий протокол «заднім числом». position — порядковий номер (з 1), без нього — в кінець.",
    inputSchema: { ...protocolRef, item, position: z.number().int().min(1).optional() },
    annotations: rw,
  }, async (a) => {
    const r = await j.addItem(pickRef(a), a.item, a.position);
    return { protocol: protocolLabel(r.protocol), itemId: r.item.id, position: r.position };
  });

  tool("item_update", {
    title: "Змінити питання",
    description: "Змінює текст питання: назву, слухали, виступили, ухвалили, голосування.",
    inputSchema: { ...protocolRef, itemId: z.string(), set: item.partial() },
    annotations: rw,
  }, (a) => j.updateItem(pickRef(a), a.itemId, a.set));

  tool("item_remove", {
    title: "Вилучити питання",
    description: "Вилучає питання з порядку денного протоколу (у чернетці; до changes_apply у Drive нічого не змінюється).",
    inputSchema: { ...protocolRef, itemId: z.string() },
    annotations: { ...rw, destructiveHint: true },
  }, (a) => j.removeItem(pickRef(a), a.itemId));

  tool("items_move", {
    title: "Перенести питання",
    description: "Переносить одне або кілька питань з одного протоколу в інший (або змінює порядок у тому самому). Обидва протоколи стають чернетками.",
    inputSchema: {
      from: z.object(protocolRef), itemIds: z.array(z.string()).min(1),
      to: z.object(protocolRef), position: z.number().int().min(1).optional(),
    },
    annotations: rw,
  }, async (a) => {
    const r = await j.moveItems(a.from, a.itemIds, a.to, a.position);
    return { from: shortProtocol(r.from), to: shortProtocol(r.to) };
  });

  // ---------- Погодження і запис у Drive ----------
  tool("changes_pending", {
    title: "Незастосовані правки",
    description: "Протоколи з правками, які ще не записані в Drive. Використовуйте, щоб запропонувати секретарю записати все одразу.",
    inputSchema: {}, annotations: ro,
  }, async () => (await j.pending()).map(shortProtocol));

  tool("changes_preview", {
    title: "Показати правку",
    description: "Показує, що зміниться в документі: порівняння «було / стане» по рядках (+ додано, − вилучено) і повний новий текст. Покажіть це секретарю перед changes_apply.",
    inputSchema: { ...protocolRef, full: z.boolean().optional().describe("Додати повний текст нової редакції") },
    annotations: ro,
  }, async (a) => {
    const p = await j.get(pickRef(a));
    const st = await j.settings();
    const sty = await j.style();
    const after = protocolText(p, st, sty);
    const before = p.applied ? protocolText({ ...p, ...p.applied }, st, sty) : "";
    return {
      protocol: protocolLabel(p), draft: !!p.dirty,
      target: p.origin === "imported" && p.driveFileId ? "імпортований документ: changes_apply його не перезаписує, нові питання дописуються точково через doc_paragraphs → doc_edit; текст нижче — лише вміст журналу, не майбутній документ" : p.driveFileId ? "нова редакція наявного файлу в Drive (попередня збережеться в історії версій)" : "новий файл у Drive",
      diff: p.applied ? lineDiff(before, after) : "(новий документ)",
      ...(a.full || !p.applied ? { text: after } : {}),
    };
  });

  tool("changes_apply", {
    title: "Записати в Drive",
    description: "Записує правки в Google Drive: один протокол, кілька (protocolIds) або всі чернетки (all=true). Викликайте ЛИШЕ після того, як секретар сказала «так» — або на показане прев'ю, або на пропозицію записати все одразу. confirmed=true означає, що згоду отримано. Попередня редакція файлу зберігається в історії версій Drive.",
    inputSchema: {
      ...protocolRef,
      protocolIds: z.array(z.string()).optional(),
      all: z.boolean().optional().describe("Записати всі незастосовані правки"),
      confirmed: z.literal(true),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    const st = await j.settings();
    let targets;
    if (a.all) targets = await j.pending();
    else if (a.protocolIds?.length) targets = await Promise.all(a.protocolIds.map((id) => j.get({ protocolId: id })));
    else targets = [await j.get(pickRef(a))];
    if (!targets.length) return "Незастосованих правок немає.";
    // Імпортовані протоколи — це підписані документи. Їх не можна перезбирати з короткого індексу:
    // нові питання дописуються точково через doc_paragraphs → doc_edit, решта тексту не змінюється.
    const imported = targets.filter((p) => p.origin === "imported" && p.driveFileId);
    if (imported.length && !a.all) throw new JournalError(`Протокол ${imported.map(protocolLabel).join(", ")} імпортовано з наявного документа. Його не перезаписуємо цілком: прочитайте абзаци (doc_paragraphs) і допишіть нові питання точково (doc_edit) — решта тексту лишиться як є.`);
    targets = targets.filter((p) => !imported.includes(p));
    const done = [];
    const skipped = imported.map((p) => ({ protocol: protocolLabel(p), reason: "імпортований документ: допишіть через doc_edit" }));
    for (const p of targets) {
      const buf = await protocolDocx(p, st, await j.style());
      let file;
      if (p.driveFileId) file = await d.replaceContent(p.driveFileId, buf);
      else {
        const folder = st.folders?.protocols || st.driveFolderId;
        if (!folder) throw new JournalError("Не вказано папку для протоколів (settings_update → folders.protocols).");
        file = await d.createDocx(folder, fileName(p), buf);
      }
      await j.markApplied(p.id, file.id, file.webViewLink);
      done.push({ protocol: protocolLabel(p), file: file.name, url: file.webViewLink });
    }
    return skipped.length ? { written: done, skipped } : { written: done };
  });

  // ---------- Точкові правки будь-якого документа на Диску (.docx і Google Docs) ----------
  // Журнал — список протоколів; зміст документів Claude секретаря править прямо в документах.
  // Безпека: лише точкові правки (решта документа без змін), прев'ю, пробна копія перед записом, нічого не видаляється.
  const TEST_TTL = 24 * 3600 * 1000;
  async function docFile(a) {
    const d = needDrive();
    let p = null, fileId = a.fileId;
    if (!fileId) {
      p = await j.get(pickRef(a));
      if (!p.driveFileId) throw new JournalError("У протоколу немає файлу в Drive.");
      fileId = p.driveFileId;
    } else {
      p = (await j.list()).find((x) => x.driveFileId === fileId) ?? null;
    }
    const meta = await withAccess(() => d.meta(fileId));
    let buffer, googleDoc = false;
    if (meta.mimeType === MIME.docx) buffer = await d.download(fileId);
    else if (meta.mimeType === MIME.doc) { buffer = await d.exportDocx(fileId); googleDoc = true; }
    else throw new JournalError(`Файл «${meta.name}» у форматі ${meta.mimeType}. Точкові правки працюють з .docx і Google Docs.`);
    return { d, p, fileId, meta, buffer, googleDoc };
  }
  const docLabel = (f) => ({ file: f.meta.name, fileId: f.fileId, url: f.meta.webViewLink, modified: f.meta.modifiedTime, format: f.googleDoc ? "Google Docs" : ".docx", ...(f.p ? { protocol: protocolLabel(f.p) } : {}) });
  const GDOC_NOTE = "Це Google Doc: при записі Google перетворює документ через .docx, тож дрібне оформлення (шрифти, відступи, коментарі) може трохи змінитися. Тому спершу пробна копія і перевірка її секретарем.";
  const docRef = { ...protocolRef, fileId: z.string().optional().describe("Ідентифікатор будь-якого документа на Диску секретаря (з drive_search або drive_list). Або вкажіть протокол.") };

  tool("doc_paragraphs", {
    title: "Абзаци документа",
    description: "Повертає абзаци будь-якого документа на Диску секретаря (.docx або Google Docs) з номерами i: текст і чи абзац є пунктом автоматичного списку (numbered). Документ задається fileId або протоколом журналу. Потрібно перед doc_edit, щоб знайти, що і де правити.",
    inputSchema: docRef,
    annotations: { ...ro, openWorldHint: true },
  }, async (a) => {
    const f = await docFile(a);
    const { xml } = await loadDocx(f.buffer);
    return { ...docLabel(f), ...(f.googleDoc ? { note: GDOC_NOTE } : {}), paragraphs: paragraphs(xml) };
  });

  const docOp = z.object({
    insertAfter: z.number().int().optional().describe("Вставити новий абзац після абзацу з цим номером (номери — з doc_paragraphs, до правок)."),
    like: z.number().int().optional().describe("Номер абзацу-зразка: новий абзац отримає його оформлення (відступи, інтервали, нумерацію списку). Жирний/звичайний шрифт: lead — як перший фрагмент зразка, text — як останній."),
    lead: z.string().optional().describe("Початок абзацу в оформленні першого фрагмента зразка, напр. «СЛУХАЛИ: » (жирним, якщо так у зразку)."),
    text: z.string().optional().describe("Текст нового абзацу (після lead)."),
    replaceIn: z.number().int().optional().describe("Замінити фрагмент тексту в абзаці з цим номером (виправити помилку, перенумерувати «4.1» на «5.1»)."),
    from: z.string().optional(), to: z.string().optional(),
    anchor: z.string().optional().describe("Перші слова абзацу insertAfter/replaceIn — для перевірки, що номер вказано правильно."),
  });

  tool("doc_edit", {
    title: "Правити документ на Диску",
    description: "Точково змінює будь-який документ на Диску секретаря (.docx або Google Docs; fileId або протокол журналу): вставляє нові абзаци (оформлення береться з абзацу-зразка) і замінює фрагменти тексту (виправлення помилок). Решта документа — шапка, присутні, наявні питання, підписи, оформлення — лишається без змін. Документи не видаляються. mode: preview — нічого не записує, показує зміни; test_copy — робить копію «ТЕСТ — …» у папці «Тестові копії» і записує правки в неї (оригінал не змінюється); write — записує в сам файл (попередня редакція лишається в історії версій Drive). Порядок: preview → показати секретарю → після її «так» test_copy → вона дивиться копію → після її «так» write з тими самими ops. write можливий лише після пробної копії цього файлу за останню добу. test_copy і write — з confirmed=true. Якщо документ — протокол журналу, запис позначає його чернетку записаною.",
    inputSchema: {
      ...docRef,
      ops: z.array(docOp).min(1),
      mode: z.enum(["preview", "test_copy", "write"]),
      confirmed: z.boolean().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const f = await docFile(a);
    const { d, p, fileId, meta } = f;
    let res;
    try { res = await editDocx(f.buffer, a.ops); } catch (e) { if (e instanceof DocxEditError) throw new JournalError(e.message); throw e; }
    const info = { ...docLabel(f), ...(f.googleDoc ? { note: GDOC_NOTE } : {}) };
    if (a.mode === "preview") return { ...info, changes: res.diff, written: false };
    if (a.confirmed !== true) throw new JournalError("Запис лише після «так» секретаря: передайте confirmed=true.");
    if (a.mode === "test_copy") {
      const st = await j.settings();
      let testFolder = st.testFolderId;
      if (!testFolder) {
        const tf = await d.createFolder("Тестові копії журналу", st.driveFolderId || undefined);
        await j.updateSettings({ testFolderId: tf.id });
        testFolder = tf.id;
      }
      const copy = await d.copy(fileId, `ТЕСТ — ${meta.name}`, testFolder);
      const file = await d.replaceContent(copy.id, res.buffer);
      await store.put("doc_tests", fileId, { fileId, copyId: copy.id, at: new Date().toISOString() });
      return { ...info, testCopy: { name: file.name || copy.name, fileId: copy.id, url: file.webViewLink || copy.webViewLink }, changes: res.diff, note: "Оригінал не змінено. Покажіть секретарю копію (посилання або drive_read). Після її «так» — write з тими самими ops." + (f.googleDoc ? " " + GDOC_NOTE : "") };
    }
    const t = await store.get("doc_tests", fileId);
    if (!t || Date.now() - Date.parse(t.at) > TEST_TTL) throw new JournalError("Спершу пробна копія: doc_edit з mode=test_copy, секретар перевіряє копію, потім write з тими самими ops.");
    const file = await d.replaceContent(fileId, res.buffer);
    if (p) await j.markApplied(p.id, fileId, file.webViewLink || p.driveUrl);
    return { ...info, url: file.webViewLink || meta.webViewLink, changes: res.diff, written: true };
  });

  tool("changes_rollback", {
    title: "Відкотити запис",
    description: "Повертає протокол у журналі до попередньої записаної редакції (як чернетку). Щоб повернути й файл у Drive, після згоди секретаря виконайте changes_apply.",
    inputSchema: protocolRef,
    annotations: rw,
  }, async (a) => shortProtocol(await j.rollback(pickRef(a))));

  tool("changes_discard", {
    title: "Скасувати правки",
    description: "Повертає протокол у журналі до стану, записаного в Drive. Для нового протоколу, який ще не записували, вилучає чернетку.",
    inputSchema: protocolRef,
    annotations: { ...rw, destructiveHint: true },
  }, async (a) => { const r = await j.discard(pickRef(a)); return r ? shortProtocol(r) : "Чернетку вилучено."; });

  // ---------- Доповідна ----------
  tool("memo_register", {
    title: "Зареєструвати доповідну",
    description: "Реєструє доповідну записку (напр. до ректора) з переліком питань, які мають бути в протоколах. Для кожного питання по можливості вкажіть навчальний рік, очікуваний номер і дату протоколу.",
    inputSchema: {
      title: z.string(), date: z.string().optional(), driveFileId: z.string().optional(),
      items: z.array(z.object({
        text: z.string(), year: z.string().optional(),
        expectedProtocolNumber: z.number().int().optional(), expectedDate: z.string().optional(),
      })).min(1),
    },
    annotations: rw,
  }, async (a) => {
    const m = await j.registerMemo({ ...a, sourceFileId: a.driveFileId });
    if (a.driveFileId) await j.registerDocument({ kind: "memo", title: a.title, date: a.date, fileId: a.driveFileId });
    return { memoId: m.id, items: m.items.map((x) => ({ memoItemId: x.id, text: x.text })) };
  });

  tool("memo_coverage", {
    title: "Звірка з доповідною",
    description: "Для кожного питання доповідної: чи пов'язане воно з питанням протоколу, і порядок денний протоколів-кандидатів (за роком, номером, датою). Чи є питання в протоколі по суті, вирішуєте ви, порівнюючи тексти.",
    inputSchema: { memoId: z.string().optional() }, annotations: ro,
  }, (a) => j.memoCoverage(a.memoId));

  tool("memo_link_item", {
    title: "Позначити питання доповідної як наявне",
    description: "Пов'язує питання доповідної з питанням, яке вже є в протоколі. Документ не змінюється.",
    inputSchema: { memoItemId: z.string(), ...protocolRef, itemId: z.string() },
    annotations: rw,
  }, (a) => j.linkMemoItem(a.memoItemId, pickRef(a), a.itemId));

  // ---------- Витяги ----------
  tool("extract_register", {
    title: "Зареєструвати витяг",
    description: "Реєструє витяг з протоколу (одне питання). Якщо протоколу з таким номером ще немає, витяг позначається як «без протоколу».",
    inputSchema: {
      protocolNumber: z.number().int(), suffix: z.string().optional(), date: z.string(), year: z.string().optional(),
      item, driveFileId: z.string().optional(),
    },
    annotations: rw,
  }, async (a) => {
    const e = await j.registerExtract({ ...a, sourceFileId: a.driveFileId });
    if (a.driveFileId) await j.registerDocument({ kind: "extract", title: `Витяг з протоколу № ${a.protocolNumber} від ${uaDate(e.date)}`, date: e.date, fileId: a.driveFileId, protocolId: e.protocolId });
    return { extractId: e.id, hasProtocol: !!e.protocolId };
  });

  tool("extracts_list", {
    title: "Витяги",
    description: "Перелік зареєстрованих витягів; withoutProtocol=true — лише ті, для яких немає протоколу.",
    inputSchema: { withoutProtocol: z.boolean().optional() }, annotations: ro,
  }, async (a) => (await j.listExtracts(a)).map((e) => ({ extractId: e.id, protocol: `№ ${e.protocolNumber}${e.suffix} від ${uaDate(e.date)}`, year: e.year, title: e.item.title, protocolId: e.protocolId })));

  tool("protocol_from_extract", {
    title: "Протокол з витягу",
    description: "Створює протокол (чернетку) з тим самим номером і датою, що у витягу, і з питанням витягу. Інші питання засідання, присутніх і підписи передайте, якщо секретар їх назвала, — не вигадуйте.",
    inputSchema: {
      extractId: z.string(), itemsBefore: z.array(item).optional(), itemsAfter: z.array(item).optional(),
      present: z.array(z.string()).optional(), absent: z.array(z.string()).optional(), chair: z.string().optional(), secretary: z.string().optional(), title: z.string().optional(),
    },
    annotations: rw,
  }, async (a) => { const { extractId, ...extra } = a; return shortProtocol(await j.protocolFromExtract(extractId, extra)); });

  tool("extract_make", {
    title: "Сформувати витяг",
    description: "Формує витяг з протоколу щодо одного питання і зберігає .docx у папку витягів. Протокол не має бути чернеткою. Викликайте після підтвердження секретаря.",
    inputSchema: { ...protocolRef, itemId: z.string(), confirmed: z.literal(true) },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    const p = await j.get(pickRef(a));
    if (p.dirty) throw new JournalError("У протоколі є незаписані правки. Спершу changes_apply або changes_discard.");
    const st = await j.settings();
    const it = p.items.find((x) => x.id === a.itemId);
    const folder = st.folders?.extracts || st.driveFolderId;
    if (!folder) throw new JournalError("Не вказано папку для витягів (settings_update → folders.extracts).");
    const file = await d.createDocx(folder, fileName(p, "extract", it ?? { title: "" }), await extractDocx(p, a.itemId, st, await j.style()));
    await j.registerDocument({ kind: "extract", title: file.name, date: p.date, fileId: file.id, url: file.webViewLink, protocolId: p.id });
    return { file: file.name, url: file.webViewLink };
  });

  // ---------- Google Drive ----------
  tool("drive_list", {
    title: "Файли в Drive",
    description: "Файли в папці журналу (або в іншій папці за folderId) на Диску секретаря. Позначає, які вже проіндексовано (indexed). Якщо потрібного файлу не видно, секретарю треба заново підключити Диск на сторінці підключення і дозволити доступ до Диска.",
    inputSchema: { folderId: z.string().optional(), query: z.string().optional().describe("Частина назви файлу"), pageToken: z.string().optional() },
    annotations: { ...ro, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    const st = await j.settings();
    const folder = a.folderId || st.driveFolderId;
    const known = new Set([...(await j.list()).map((p) => p.driveFileId), ...(await j.listDocuments()).map((x) => x.fileId)].filter(Boolean));
    // З повним доступом (drive) видно всі файли папки; зі старою згодою drive.file — лише вибрані й створені журналом.
    const res = folder ? await d.list(folder, a) : { files: [] };
    const seen = new Set(res.files.map((f) => f.id));
    const selected = (await store.list("drive_selection")).filter((f) => !seen.has(f.id) && (!a.query || f.name.toLowerCase().includes(a.query.toLowerCase())));
    const files = [...res.files, ...selected.map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType }))];
    return { files: files.map((f) => ({ ...f, indexed: known.has(f.id) })), notIndexed: files.filter((f) => !known.has(f.id) && f.mimeType !== "application/vnd.google-apps.folder").length, nextPageToken: res.nextPageToken ?? null };
  });

  tool("drive_read", {
    title: "Прочитати документ з Drive",
    description: "Повертає текст документа (Google Docs, .docx, текст) для розбору: номер, дата, присутні, порядок денний, рішення.",
    inputSchema: { fileId: z.string() },
    annotations: { ...ro, openWorldHint: true },
  }, async (a) => {
    const { file, text } = await withAccess(() => needDrive().readText(a.fileId));
    return { file: { id: file.id, name: file.name, url: file.webViewLink, modified: file.modifiedTime }, text: text.length > 60000 ? text.slice(0, 60000) + "\n…(обрізано)" : text };
  });

  tool("drive_search", {
    title: "Пошук на всьому Диску",
    description: "Шукає файли на всьому Диску секретаря, не лише в папці журналу: за частиною назви (name), за текстом усередині (fullText), у папці (folderId), за типом (kind). Повертає fileId для drive_read, doc_paragraphs і doc_edit.",
    inputSchema: {
      name: z.string().optional(), fullText: z.string().optional(), folderId: z.string().optional(),
      kind: z.enum(["docx", "google_doc", "folder", "pdf", "google_sheet", "xlsx"]).optional(), pageToken: z.string().optional(),
    },
    annotations: { ...ro, openWorldHint: true },
  }, async (a) => {
    const mime = { docx: MIME.docx, google_doc: MIME.doc, folder: MIME.folder, pdf: "application/pdf", google_sheet: MIME.sheet, xlsx: MIME.xlsx }[a.kind];
    const res = await needDrive().search({ ...a, mimeType: mime });
    const known = new Map((await j.list()).filter((p) => p.driveFileId).map((p) => [p.driveFileId, protocolLabel(p)]));
    return { files: res.files.map((f) => ({ ...f, protocol: known.get(f.id) ?? null })), nextPageToken: res.nextPageToken ?? null };
  });

  tool("drive_file_update", {
    title: "Перейменувати або перемістити файл",
    description: "Перейменовує файл або переносить його в іншу папку на Диску секретаря. Нічого не видаляє. Лише після «так» секретаря (confirmed=true).",
    inputSchema: {
      fileId: z.string(), name: z.string().optional(),
      moveTo: z.string().optional().describe("Ідентифікатор папки, куди перенести"),
      confirmed: z.literal(true),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    if (!a.name && !a.moveTo) throw new JournalError("Вкажіть name або moveTo.");
    const m = await withAccess(() => d.meta(a.fileId));
    const f = await d.updateMeta(a.fileId, { name: a.name, ...(a.moveTo ? { addParent: a.moveTo, removeParent: (m.parents || []).join(",") || undefined } : {}) });
    return { fileId: f.id, name: f.name, url: f.webViewLink, parents: f.parents };
  });

  tool("drive_create_folder", {
    title: "Нова папка",
    description: "Створює папку на Диску секретаря: у корені «Мого диска» або в іншій папці (parentId).",
    inputSchema: { name: z.string(), parentId: z.string().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const f = await needDrive().createFolder(a.name, a.parentId);
    return { folderId: f.id, name: f.name, url: f.webViewLink };
  });

  tool("drive_create_file", {
    title: "Новий файл",
    description: "Створює новий файл у будь-якій папці Диска (без реєстрації в журналі; протоколи, витяги й доповідні краще додавати через drive_upload): google_doc з тексту, docx з base64, google_sheet з рядків (rows — масив рядків таблиці, перший — заголовки). Наявні файли не змінюються.",
    inputSchema: {
      name: z.string(), folderId: z.string().optional(),
      kind: z.enum(["google_doc", "docx", "google_sheet"]),
      text: z.string().optional(), base64: z.string().optional(),
      rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))).optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    let f;
    if (a.kind === "google_doc") f = await d.createDoc(a.folderId, a.name, a.text ?? "");
    else if (a.kind === "docx") { if (!a.base64) throw new JournalError("Для docx потрібен base64."); f = await d.createDocx(a.folderId, a.name.endsWith(".docx") ? a.name : `${a.name}.docx`, Buffer.from(a.base64, "base64")); }
    else f = await d.createSheet(a.folderId, a.name, a.rows ?? []);
    return { fileId: f.id, name: f.name, url: f.webViewLink, mimeType: f.mimeType };
  });

  tool("drive_copy", {
    title: "Копія файлу",
    description: "Робить копію будь-якого файлу (у тій самій або іншій папці). convertToGoogle=true перетворює копію .docx на Google Doc, а .xlsx — на Google Таблицю (оригінал не змінюється); так .xlsx-реєстр можна читати й правити через sheet_*.",
    inputSchema: { fileId: z.string(), name: z.string().optional(), folderId: z.string().optional(), convertToGoogle: z.boolean().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    const m = await withAccess(() => d.meta(a.fileId));
    const to = a.convertToGoogle ? ({ [MIME.docx]: MIME.doc, [MIME.xlsx]: MIME.sheet }[m.mimeType]) : undefined;
    if (a.convertToGoogle && !to) throw new JournalError(`Перетворення підтримується для .docx і .xlsx, а цей файл — ${m.mimeType}.`);
    const c = await d.copy(a.fileId, a.name || `Копія — ${m.name}`, a.folderId || (m.parents || [])[0], to);
    return { fileId: c.id, name: c.name, url: c.webViewLink, mimeType: c.mimeType };
  });

  // ---------- Google Таблиці (реєстри) ----------
  async function sheetFile(fileId) {
    const d = needDrive();
    const m = await withAccess(() => d.meta(fileId));
    if (m.mimeType === MIME.xlsx) throw new JournalError(`«${m.name}» — файл .xlsx. Зробіть його копію Google Таблицею (drive_copy з convertToGoogle=true) і працюйте з копією, або відкрийте його в Google Таблицях і збережіть як Google Таблицю.`);
    if (m.mimeType !== MIME.sheet) throw new JournalError(`«${m.name}» не є Google Таблицею (${m.mimeType}).`);
    return { d, m };
  }
  const cell = z.union([z.string(), z.number(), z.boolean(), z.null()]);
  const sheetRows = z.array(z.array(cell));
  const padTo = (rows, h, w) => Array.from({ length: h }, (_, r) => Array.from({ length: w }, (_, c) => rows?.[r]?.[c] ?? ""));

  tool("sheet_read", {
    title: "Прочитати таблицю",
    description: "Читає Google Таблицю (реєстр): назви аркушів і значення клітинок. range у нотації A1, напр. «Аркуш1!A1:H200» або просто назва аркуша. Без range — перелік аркушів і перші 200 рядків першого аркуша.",
    inputSchema: { fileId: z.string(), range: z.string().optional() },
    annotations: { ...ro, openWorldHint: true },
  }, async (a) => {
    const { d, m } = await sheetFile(a.fileId);
    const info = await d.sheetInfo(a.fileId);
    const sheets = (info.sheets || []).map((s) => ({ title: s.properties.title, rows: s.properties.gridProperties?.rowCount, columns: s.properties.gridProperties?.columnCount }));
    const range = a.range || (sheets[0] ? `'${sheets[0].title.replace(/'/g, "''")}'!A1:Z200` : "A1:Z200");
    const v = await d.sheetGet(a.fileId, range);
    return { file: m.name, fileId: a.fileId, url: m.webViewLink, sheets, range: v.range, values: v.values || [] };
  });

  tool("sheet_update", {
    title: "Змінити клітинки таблиці",
    description: "Записує значення в діапазон Google Таблиці (range у нотації A1, напр. «Реєстр!B5:D5»; values — рядки). Формули починаються з «=». mode=preview нічого не записує і показує «було / стане»; mode=write записує після «так» секретаря (confirmed=true). Попередні значення лишаються в історії версій таблиці.",
    inputSchema: { fileId: z.string(), range: z.string(), values: sheetRows, mode: z.enum(["preview", "write"]), confirmed: z.boolean().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const { d, m } = await sheetFile(a.fileId);
    const cur = await d.sheetGet(a.fileId, a.range);
    const h = a.values.length, w = Math.max(...a.values.map((r) => r.length));
    const before = padTo(cur.values, h, w);
    const changes = [];
    a.values.forEach((row, r) => row.forEach((val, c) => { const was = before[r][c]; const next = val ?? ""; if (String(was) !== String(next)) changes.push({ row: r + 1, column: c + 1, before: was, after: next }); }));
    if (a.mode === "preview") return { file: m.name, range: cur.range || a.range, changes, written: false };
    if (a.confirmed !== true) throw new JournalError("Запис лише після «так» секретаря: передайте confirmed=true.");
    const res = await d.sheetSet(a.fileId, a.range, a.values.map((r) => r.map((x) => x ?? "")));
    return { file: m.name, url: m.webViewLink, updatedRange: res.updatedRange, updatedCells: res.updatedCells, changes, written: true };
  });

  tool("sheet_append", {
    title: "Додати рядки в таблицю",
    description: "Додає рядки в кінець таблиці на аркуші (range — назва аркуша або діапазон заголовків, напр. «Реєстр!A1:H1»). mode=preview показує, що буде додано; mode=write — після «так» секретаря (confirmed=true).",
    inputSchema: { fileId: z.string(), range: z.string(), rows: sheetRows.min(1), mode: z.enum(["preview", "write"]), confirmed: z.boolean().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const { d, m } = await sheetFile(a.fileId);
    if (a.mode === "preview") return { file: m.name, range: a.range, add: a.rows, written: false };
    if (a.confirmed !== true) throw new JournalError("Запис лише після «так» секретаря: передайте confirmed=true.");
    const res = await d.sheetAppend(a.fileId, a.range, a.rows.map((r) => r.map((x) => x ?? "")));
    return { file: m.name, url: m.webViewLink, updatedRange: res.updates?.updatedRange, updatedRows: res.updates?.updatedRows, written: true };
  });

  tool("drive_upload", {
    title: "Додати документ у Drive",
    description: "Зберігає документ у папку журналу на Диску секретаря і реєструє його. Так само імпортуються наявні протоколи, коли вибір файлів у Google не відкривається: секретар прикріплює файли в чат або Claude читає їх своїм конектором Google Drive, а сюди передається повний текст кожного документа (буде створено Google Doc) або base64 .docx. sourceUrl — посилання на оригінал, якщо є. Якщо папки ще немає, журнал створить «Журнал протоколів кафедри». Після імпорту протоколу розберіть текст і проіндексуйте через protocol_create з origin=imported і цим driveFileId.",
    inputSchema: {
      name: z.string(), kind: z.enum(["protocol", "extract", "memo", "incoming"]),
      text: z.string().optional(), base64: z.string().optional(), sourceUrl: z.string().url().optional(),
      date: z.string().optional(), protocolId: z.string().optional(), note: z.string().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    const st = await j.settings();
    const folderKey = { protocol: "protocols", extract: "extracts", memo: "memos", incoming: "incoming" }[a.kind];
    let folder = st.folders?.[folderKey] || st.driveFolderId;
    if (!folder) {
      const f = await d.createFolder("Журнал протоколів кафедри");
      await j.updateSettings({ driveFolderId: f.id, driveFolderName: f.name, driveFolderCreated: true, folders: { ...st.folders, protocols: st.folders?.protocols || f.id } });
      folder = f.id;
    }
    let file;
    if (a.base64) file = await d.createDocx(folder, a.name.endsWith(".docx") ? a.name : `${a.name}.docx`, Buffer.from(a.base64, "base64"));
    else if (a.text) file = await d.createDoc(folder, a.name, a.text);
    else throw new JournalError("Потрібен text або base64.");
    const doc = await j.registerDocument({ kind: a.kind, title: a.name, date: a.date, fileId: file.id, url: file.webViewLink, protocolId: a.protocolId, note: [a.note, a.sourceUrl && `Оригінал: ${a.sourceUrl}`].filter(Boolean).join("\n") || undefined });
    return { documentId: doc.id, fileId: file.id, url: file.webViewLink, next: a.kind === "protocol" ? "Розберіть текст і проіндексуйте через protocol_create з origin=imported і цим driveFileId." : undefined };
  });

  tool("documents_list", {
    title: "Реєстр документів",
    description: "Зареєстровані документи (доповідні, витяги, вхідні), за видом або протоколом.",
    inputSchema: { kind: z.enum(["protocol", "extract", "memo", "incoming"]).optional(), protocolId: z.string().optional() },
    annotations: ro,
  }, (a) => j.listDocuments(a));

  // ---------- Завдання ----------
  tool("task_create", {
    title: "Нове завдання",
    description: "Записує доручення секретаря (напр. «дописати питання з доповідної в протоколи 2024/2025»). Можна прив'язати до протоколу або питання доповідної, вказати строк.",
    inputSchema: { title: z.string(), details: z.string().optional(), protocolId: z.string().optional(), memoItemId: z.string().optional(), due: z.string().optional() },
    annotations: rw,
  }, (a) => j.createTask(a));

  tool("task_list", {
    title: "Завдання",
    description: "Перелік завдань: open (типово), done або all.",
    inputSchema: { status: z.enum(["open", "done", "all"]).optional(), protocolId: z.string().optional() },
    annotations: ro,
  }, (a) => j.listTasks(a));

  tool("task_close", {
    title: "Закрити завдання",
    description: "Позначає завдання виконаним, з коротким результатом.",
    inputSchema: { taskId: z.string(), result: z.string().optional() },
    annotations: rw,
  }, (a) => j.closeTask(a.taskId, a.result));

  // ---------- Стиль протоколів ----------
  tool("style_get", {
    title: "Профіль стилю",
    description: "Як оформлено протоколи кафедри: шапка, назва, мітки СЛУХАЛИ/УХВАЛИЛИ, формат дати й голосування, підписи, типові формулювання (phrasebook). За ним формуються всі нові документи.",
    inputSchema: {}, annotations: ro,
  }, () => j.style());

  tool("style_learn", {
    title: "Зразки для вивчення стилю",
    description: "Повертає тексти кількох проіндексованих протоколів (з Drive) як зразки. Проаналізуйте їх: шапку, назву, як записано присутніх, мітки, формат дати, голосування, підписи, типові формулювання рішень. Потім збережіть результат через style_save.",
    inputSchema: { year: z.string().optional(), limit: z.number().int().min(1).max(10).optional() },
    annotations: { ...ro, openWorldHint: true },
  }, async (a) => {
    const d = needDrive();
    const ps = (await j.list({ year: a.year })).filter((p) => p.driveFileId && p.origin === "imported");
    if (!ps.length) throw new JournalError("Ще немає проіндексованих протоколів з Drive. Спершу drive_list → drive_read → protocol_create з origin=imported.");
    const step = Math.max(1, Math.floor(ps.length / (a.limit ?? 5)));
    const picked = ps.filter((_, i) => i % step === 0).slice(0, a.limit ?? 5);
    const samples = [];
    for (const p of picked) {
      const { text } = await d.readText(p.driveFileId);
      samples.push({ protocol: protocolLabel(p), fileId: p.driveFileId, text: text.slice(0, 15000) });
    }
    return { current: await j.style(), samples };
  });

  tool("style_save", {
    title: "Зберегти профіль стилю",
    description: "Зберігає профіль стилю, виведений із наявних протоколів. Шаблони підтримують {number}, {date}, {meetingTitle}, {chair}, {secretary}, {institution}, {faculty}, {department}; голосування — {for}, {against}, {abstained}. learnedFrom — fileId протоколів-зразків.",
    inputSchema: {
      headerLines: z.array(z.string()).optional(), titleTemplate: z.string().optional(), subtitleTemplate: z.string().optional(),
      dateFormat: z.enum(["dd.mm.yyyy", "d MMMM yyyy р.", "dd MMMM yyyy р."]).optional(),
      presentLabel: z.string().optional(), absentLabel: z.string().optional(), invitedLabel: z.string().optional(),
      agendaHeading: z.string().optional(), heardLabel: z.string().optional(), spokeLabel: z.string().optional(), decidedLabel: z.string().optional(),
      votesTemplate: z.string().optional(), signatureLines: z.array(z.string()).optional(),
      extractTitle: z.string().optional(), extractSubtitle: z.string().optional(), extractFooter: z.string().optional(),
      personFormat: z.enum(["short", "full"]).optional(),
      phrasebook: z.array(z.string()).optional().describe("Типові формулювання, як у протоколах кафедри"),
      notes: z.string().optional(), learnedFrom: z.array(z.string()).optional(),
    },
    annotations: rw,
  }, (a) => j.saveStyle(a));

  // ---------- Довідник людей ----------
  tool("people_list", {
    title: "Довідник людей",
    description: "Члени кафедри та інші відповідальні особи: ПІБ, коротке ім'я, посада, науковий ступінь і звання, ролі (head — завідувач/голова, secretary — секретар, member — член кафедри, speaker — постійний доповідач, guest — запрошений).",
    inputSchema: { role: z.enum(["head", "secretary", "member", "speaker", "guest"]).optional(), includeInactive: z.boolean().optional() },
    annotations: ro,
  }, (a) => j.listPeople(a));

  tool("person_upsert", {
    title: "Додати або змінити людину",
    description: "Додає людину в довідник або змінює (з personId). Роль head і secretary може мати лише одна активна людина. Щоб людина більше не підставлялась у нові протоколи, передайте active=false.",
    inputSchema: {
      personId: z.string().optional(), fullName: z.string().optional().describe("Прізвище Ім'я По батькові"),
      shortName: z.string().optional().describe("Як пишуть у протоколі, напр. «Коваленко Т. В.»; без нього складається автоматично"),
      position: z.string().optional(), degree: z.string().optional().describe("Науковий ступінь"), title: z.string().optional().describe("Вчене звання"),
      roles: z.array(z.enum(["head", "secretary", "member", "speaker", "guest"])).optional(),
      active: z.boolean().optional(), note: z.string().optional(),
    },
    annotations: rw,
  }, (a) => j.upsertPerson(a));

  // ---------- Налаштування і доступ ----------
  tool("settings_get", {
    title: "Налаштування",
    description: "Реквізити для шапки (заклад, факультет, кафедра), голова і секретар за замовчуванням, папки Drive, місяць початку року нумерації (1 — календарний рік, як на кафедрі).",
    inputSchema: {}, annotations: ro,
  }, () => j.settings());

  tool("settings_update", {
    title: "Змінити налаштування",
    description: "Змінює реквізити, голову/секретаря за замовчуванням, папки Drive (driveFolderId і folders.protocols / extracts / memos / incoming).",
    inputSchema: {
      institution: z.string().optional(), faculty: z.string().optional(), department: z.string().optional(), meetingTitle: z.string().optional(),
      chair: z.string().optional(), secretary: z.string().optional(), yearStartMonth: z.number().int().min(1).max(12).optional(),
      driveFolderId: z.string().optional(),
      folders: z.object({ protocols: z.string().optional(), extracts: z.string().optional(), memos: z.string().optional(), incoming: z.string().optional() }).optional(),
    },
    annotations: rw,
  }, async (a) => {
    const cur = await j.settings();
    return j.updateSettings({ ...a, ...(a.folders ? { folders: { ...cur.folders, ...a.folders } } : {}) });
  });

  tool("access_list", {
    title: "Доступ до інтерфейсу",
    description: "Хто може входити в інтерфейс журналу (Google-акаунт і роль).",
    inputSchema: {}, annotations: ro,
  }, () => j.listUsers());

  tool("access_set", {
    title: "Надати доступ",
    description: "Додає або змінює доступ до інтерфейсу для Google-акаунта. Ролі: owner (керує доступом), editor, viewer (лише перегляд). Перед викликом перепитайте адресу в секретаря.",
    inputSchema: { email: z.string().email(), role: z.enum(["owner", "editor", "viewer"]), name: z.string().optional() },
    annotations: rw,
  }, (a) => j.setUser(a.email, a));

  tool("access_remove", {
    title: "Забрати доступ",
    description: "Забирає доступ до інтерфейсу. Останнього власника вилучити не можна.",
    inputSchema: { email: z.string().email() },
    annotations: { ...rw, destructiveHint: true },
  }, (a) => j.removeUser(a.email));

  return server;
}
