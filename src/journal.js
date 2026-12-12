// Доменна логіка журналу протоколів. Не знає ні про MCP, ні про Firestore:
// працює зі сховищем через get/list/put/del/transaction.
import { randomUUID } from "node:crypto";

export const COL = {
  protocols: "protocols",
  memos: "memos",
  extracts: "extracts",
  audit: "audit",
  settings: "settings",
  users: "users",
  tasks: "tasks",
  documents: "documents",
  people: "people",
};

// Профіль стилю: як оформлено протоколи кафедри. Заповнює Claude після читання наявних протоколів (style_save).
export const DEFAULT_STYLE = {
  headerLines: [], // шапка, рядок за рядком; порожньо — береться з settings
  titleTemplate: "ПРОТОКОЛ № {number} від {date}",
  subtitleTemplate: "{meetingTitle}",
  dateFormat: "dd.mm.yyyy", // або "d MMMM yyyy р." — «3 вересня 2025 р.»
  presentLabel: "Присутні:", absentLabel: "Відсутні:", invitedLabel: "Запрошені:",
  agendaHeading: "ПОРЯДОК ДЕННИЙ:",
  heardLabel: "СЛУХАЛИ:", spokeLabel: "ВИСТУПИЛИ:", decidedLabel: "УХВАЛИЛИ:",
  votesTemplate: "Голосували: «за» – {for}, «проти» – {against}, «утрималися» – {abstained}.",
  signatureLines: ["Голова засідання ____________ {chair}", "Секретар ____________ {secretary}"],
  extractTitle: "ВИТЯГ", extractSubtitle: "з протоколу № {number} від {date}", extractFooter: "Згідно з оригіналом.",
  personFormat: "short", // short: «Коваленко Т. В.», full: «Коваленко Тетяна Василівна»
  phrasebook: [], // типові формулювання рішень і доповідей, взяті з протоколів
  notes: "", // інші спостереження про стиль
  learnedFrom: [], // fileId протоколів, з яких зібрано профіль
};

const DEFAULT_SETTINGS = {
  institution: "",
  faculty: "",
  department: "",
  meetingTitle: "засідання кафедри",
  chair: "",
  secretary: "",
  yearStartMonth: 1, // кафедра нумерує протоколи за календарним роком, з січня (рік «2026»); 9 — навчальний рік «2025/2026»
  driveFolderId: "", // коренева папка Татьяни
  folders: { protocols: "", extracts: "", memos: "", incoming: "" }, // підпапки за видами документів
};

// Поля протоколу, з яких складається документ: їх знімок зберігаємо після запису в Drive.
const APPLIED_FIELDS = ["year", "number", "suffix", "date", "title", "attendees", "chair", "secretary", "items"];

export class JournalError extends Error {}

const now = () => new Date().toISOString();
const newId = (prefix) => `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

export function isoDate(s) {
  if (!s) throw new JournalError("Потрібна дата у форматі РРРР-ММ-ДД.");
  const m = String(s).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/) ||
    String(s).trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) throw new JournalError(`Не розпізнано дату «${s}». Формат РРРР-ММ-ДД або ДД.ММ.РРРР.`);
  const [y, mo, d] = m[1].length === 4 ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
  const dt = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  if (Number.isNaN(dt.getTime()) || dt.getUTCDate() !== Number(d)) {
    throw new JournalError(`Неіснуюча дата «${s}».`);
  }
  return `${y}-${mo}-${d}`;
}

export const uaDate = (iso) => (iso ? iso.split("-").reverse().join(".") : "");

// З цієї дати кафедра нумерує протоколи за календарним роком.
export const CALENDAR_NUMBERING_FROM = "2026-01-01";

export function academicYearOf(iso, startMonth = 9) {
  const [y, m] = iso.split("-").map(Number);
  if (startMonth === 1) return String(y); // календарний рік: «2026»
  return m >= startMonth ? `${y}/${y + 1}` : `${y - 1}/${y}`;
}

export function protocolLabel(p) {
  return `№ ${p.number}${p.suffix || ""} від ${uaDate(p.date)}`;
}

function normalizeItem(raw, origin = "original") {
  if (!raw?.title?.trim()) throw new JournalError("У питання має бути назва (title).");
  return {
    id: raw.id || newId("it"),
    title: raw.title.trim(),
    heard: raw.heard ?? "",
    spoke: raw.spoke ?? "",
    decided: raw.decided ?? "",
    votes: raw.votes ?? null,
    origin: raw.origin || origin,
    memoItemId: raw.memoItemId ?? null,
    extractId: raw.extractId ?? null,
    note: raw.note ?? "",
  };
}

function diff(before, after) {
  if (!before || !after) return null;
  const changed = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (["updatedAt"].includes(k)) continue;
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) changed[k] = { from: before[k] ?? null, to: after[k] ?? null };
  }
  return changed;
}

export function createJournal(baseStore, { actor = "mcp" } = {}) {
  // Будь-яка зміна протоколу в індексі — це чернетка: позначаємо dirty,
  // а в Drive її записує лише changes_apply після підтвердження Татьяни.
  const markDirty = (s) => ({
    ...s,
    put: (col, id, doc) => s.put(col, id, col === COL.protocols && !doc._applying
      ? { ...doc, dirty: true, pendingSince: doc.pendingSince || now() }
      : stripApplying(doc)),
  });
  const stripApplying = (doc) => { if (doc && "_applying" in doc) { const { _applying, ...rest } = doc; return rest; } return doc; };
  const store = { ...markDirty(baseStore), transaction: (fn) => baseStore.transaction((s) => fn(markDirty(s))) };
  async function style(s = store) {
    return { ...DEFAULT_STYLE, ...((await s.get(COL.settings, "style")) || {}) };
  }

  // Голова і секретар за замовчуванням: спершу з довідника людей, потім із налаштувань.
  async function defaultSigners(s, st) {
    const people = (await s.list(COL.people)).filter((x) => x.active !== false);
    const pick = (role) => people.find((x) => x.roles?.includes(role));
    const name = (x) => x && (x.shortName || x.fullName);
    return { chair: name(pick("head")) || st.chair, secretary: name(pick("secretary")) || st.secretary, members: people.filter((x) => x.roles?.includes("member")).map(name) };
  }

  async function settings(s = store) {
    return { ...DEFAULT_SETTINGS, ...(await storedSettings(s)) };
  }

  // Збережені налаштування без значень за замовчуванням. До версії 2 сюди потрапляли й типові
  // значення, зокрема yearStartMonth: 9 (навчальний рік). Кафедра нумерує за календарним роком,
  // тому старе типове значення відкидаємо; явно змінене після версії 2 зберігається.
  async function storedSettings(s = store) {
    const raw = (await s.get(COL.settings, "main")) || {};
    if ((raw.settingsVersion || 1) < 2) {
      const { yearStartMonth, ...rest } = raw;
      return rest;
    }
    return raw;
  }

  async function audit(s, tool, entity, entityId, summary, before, after) {
    const id = newId("au");
    await s.put(COL.audit, id, {
      at: now(), actor, tool, entity, entityId, summary,
      changes: diff(before, after),
      created: before ? undefined : after ?? undefined,
    });
  }

  async function allProtocols(s = store) {
    const list = await s.list(COL.protocols);
    return list.filter((p) => !p.deleted).sort(byDateThenNumber);
  }

  function byDateThenNumber(a, b) {
    return a.date.localeCompare(b.date) || a.number - b.number || (a.suffix || "").localeCompare(b.suffix || "");
  }

  async function requireProtocol(s, ref) {
    let p = null;
    if (ref.protocolId) p = await s.get(COL.protocols, ref.protocolId);
    else if (ref.year && ref.number != null) {
      p = (await allProtocols(s)).find(
        (x) => x.year === ref.year && x.number === ref.number && (x.suffix || "") === (ref.suffix || ""),
      );
    }
    if (!p || p.deleted) throw new JournalError("Протокол не знайдено. Вкажіть protocolId або навчальний рік і номер.");
    return p;
  }

  function findItem(p, itemId) {
    const i = p.items.findIndex((x) => x.id === itemId);
    if (i < 0) throw new JournalError(`У протоколі ${protocolLabel(p)} немає питання ${itemId}.`);
    return i;
  }

  async function nextNumber(s, year) {
    const nums = (await allProtocols(s)).filter((p) => p.year === year).map((p) => p.number);
    return nums.length ? Math.max(...nums) + 1 : 1;
  }

  return {
    settings: () => settings(),
    style: () => style(),

    async saveStyle(patch) {
      return store.transaction(async (s) => {
        const before = await style(s);
        const after = { ...before, ...patch, learnedFrom: [...new Set([...(before.learnedFrom ?? []), ...(patch.learnedFrom ?? [])])], updatedAt: now() };
        await s.put(COL.settings, "style", after);
        await audit(s, "style_save", "settings", "style", "Оновлено профіль стилю протоколів", before, after);
        return after;
      });
    },

    // ---- Довідник людей ----
    async listPeople({ role, includeInactive } = {}) {
      return (await store.list(COL.people))
        .filter((p) => (includeInactive || p.active !== false) && (!role || p.roles?.includes(role)))
        .sort((a, b) => a.fullName.localeCompare(b.fullName, "uk"));
    },
    async upsertPerson(input) {
      return store.transaction(async (s) => {
        const before = input.personId ? await s.get(COL.people, input.personId) : null;
        if (input.personId && !before) throw new JournalError("Людину не знайдено.");
        const { personId, ...fields } = input;
        const after = {
          active: true, roles: [], position: "", degree: "", title: "", note: "",
          ...(before || {}), ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
          id: before?.id || newId("pp"), updatedAt: now(),
        };
        if (!after.fullName) throw new JournalError("Потрібне повне ім'я (fullName).");
        if (!after.shortName) after.shortName = shortName(after.fullName);
        const sameRole = (await s.list(COL.people)).filter((x) => x.id !== after.id && x.active !== false);
        for (const role of ["head", "secretary"]) {
          const other = sameRole.find((x) => x.roles?.includes(role));
          if (after.roles.includes(role) && other) throw new JournalError(`Роль ${role} уже має ${other.fullName}. Спершу зніміть її (person_upsert з іншими roles).`);
        }
        await s.put(COL.people, after.id, after);
        await audit(s, "person_upsert", "person", after.id, `${before ? "Змінено" : "Додано"} у довідник: ${after.fullName}`, before, after);
        return after;
      });
    },

    // Одноразово: записи, яким за старим типовим значенням дали мітку навчального року
    // («2025/2026»), отримують календарний рік за датою протоколу. Змінюється лише мітка року
    // в індексі журналу: номер протоколу, документ у Drive і стан чернетки не чіпаємо.
    // Якщо в календарному році вже є такий самий номер, запис лишаємо як є і повертаємо його.
    // Протоколи до 2026 року не чіпаємо зовсім: до 2026-го кафедра нумерувала інакше, і їхні
    // мітки лишаються такими, як їх записали під час імпорту.
    async migrateYearLabels() {
      return baseStore.transaction(async (s) => {
        const stored = (await s.get(COL.settings, "main")) || {};
        const st = await settings(s);
        if (st.yearStartMonth !== 1 || (stored.yearLabelsVersion || 1) >= 2) return { changed: [], skipped: [] };
        const all = await s.list(COL.protocols);
        const taken = new Set(all.filter((p) => !String(p.year).includes("/")).map((p) => `${p.year}|${p.number}|${p.suffix || ""}`));
        const changed = [], skipped = [];
        for (const p of all) {
          if (!String(p.year).includes("/") || !p.date || p.date < CALENDAR_NUMBERING_FROM) continue;
          const year = p.date.slice(0, 4), k = `${year}|${p.number}|${p.suffix || ""}`;
          if (taken.has(k)) { skipped.push(p.id); continue; }
          taken.add(k);
          const after = { ...p, year };
          if (after.applied && after.applied.year === p.year) after.applied = { ...after.applied, year };
          await s.put(COL.protocols, p.id, after);
          changed.push(p.id);
        }
        await s.put(COL.settings, "main", { ...stored, yearLabelsVersion: 2 });
        if (changed.length || skipped.length) await audit(s, "migrate_year_labels", "settings", "main",
          `Мітки року переведено на календарний рік: ${changed.length}; лишено як є через збіг номера: ${skipped.length}`, null, { changed, skipped });
        return { changed, skipped };
      });
    },

    async updateSettings(patch) {
      return store.transaction(async (s) => {
        const before = await settings(s);
        const after = { ...before, ...patch };
        await s.put(COL.settings, "main", { ...(await storedSettings(s)), ...patch, settingsVersion: 2 });
        await audit(s, "settings_update", "settings", "main", "Змінено налаштування", before, after);
        return after;
      });
    },

    async list({ year, from, to, status, origin } = {}) {
      let list = await allProtocols();
      if (year) list = list.filter((p) => p.year === year);
      if (from) list = list.filter((p) => p.date >= isoDate(from));
      if (to) list = list.filter((p) => p.date <= isoDate(to));
      if (status) list = list.filter((p) => p.status === status);
      if (origin) list = list.filter((p) => p.origin === origin);
      return list;
    },

    get: (ref) => requireProtocol(store, ref),

    async search(query, { year } = {}) {
      const q = query.toLowerCase();
      const out = [];
      for (const p of await allProtocols()) {
        if (year && p.year !== year) continue;
        p.items.forEach((it, i) => {
          const hay = [it.title, it.heard, it.spoke, it.decided].join("\n").toLowerCase();
          if (hay.includes(q)) out.push({ protocolId: p.id, protocol: protocolLabel(p), year: p.year, position: i + 1, itemId: it.id, title: it.title });
        });
      }
      return out;
    },

    async check(year) {
      const list = (await allProtocols()).filter((p) => !year || p.year === year);
      const problems = [];
      const byYear = Map.groupBy ? Map.groupBy(list, (p) => p.year) : groupBy(list, (p) => p.year);
      for (const [y, ps] of byYear) {
        const seen = new Map();
        for (const p of ps) {
          const key = `${p.number}${p.suffix || ""}`;
          if (seen.has(key)) problems.push({ year: y, kind: "duplicate", message: `Номер ${key} використано двічі (${uaDate(seen.get(key).date)} і ${uaDate(p.date)}).` });
          seen.set(key, p);
          if (!p.items.length) problems.push({ year: y, kind: "empty", message: `Протокол ${protocolLabel(p)} без питань порядку денного.` });
          if (!p.chair || !p.secretary) problems.push({ year: y, kind: "signatures", message: `У протоколі ${protocolLabel(p)} не вказано голову або секретаря.` });
        }
        const nums = [...new Set(ps.map((p) => p.number))].sort((a, b) => a - b);
        for (let n = 1; n < (nums.at(-1) ?? 0); n++) {
          if (!nums.includes(n)) problems.push({ year: y, kind: "gap", message: `У ${y} немає протоколу № ${n}.` });
        }
        const byNum = [...ps].sort((a, b) => a.number - b.number);
        for (let i = 1; i < byNum.length; i++) {
          if (byNum[i].date < byNum[i - 1].date) {
            problems.push({ year: y, kind: "order", message: `Протокол ${protocolLabel(byNum[i])} має ранішу дату, ніж ${protocolLabel(byNum[i - 1])}.` });
          }
        }
      }
      for (const e of await store.list(COL.extracts)) {
        if (!e.protocolId && (!year || e.year === year)) {
          problems.push({ year: e.year, kind: "extract_without_protocol", message: `Є витяг з протоколу № ${e.protocolNumber} від ${uaDate(e.date)}, а самого протоколу немає.` });
        }
      }
      return problems;
    },

    async create(input) {
      return store.transaction(async (s) => {
        const st = await settings(s);
        const date = isoDate(input.date);
        const year = input.year || academicYearOf(date, st.yearStartMonth);
        const number = input.number ?? (await nextNumber(s, year));
        const suffix = input.suffix || "";
        const clash = (await allProtocols(s)).find((p) => p.year === year && p.number === number && (p.suffix || "") === suffix);
        if (clash) {
          throw new JournalError(`У ${year} вже є протокол № ${number}${suffix} від ${uaDate(clash.date)}. Оберіть інший номер або літерний індекс (suffix), напр. «${number}а».`);
        }
        const signers = await defaultSigners(s, st);
        const p = {
          id: newId("pr"),
          year, number, suffix, date,
          title: input.title || st.meetingTitle,
          status: input.status || "draft",
          origin: input.origin || "created",
          attendees: {
            // presentAllMembers: усі члени кафедри з довідника, крім названих відсутніми
            present: input.present ?? (input.presentAllMembers ? signers.members.filter((m) => !(input.absent ?? []).includes(m)) : []),
            absent: input.absent ?? [], invited: input.invited ?? [],
          },
          chair: input.chair ?? signers.chair,
          secretary: input.secretary ?? signers.secretary,
          items: (input.items ?? []).map((it) => normalizeItem(it, input.origin === "imported" ? "original" : "added")),
          driveFileId: input.driveFileId ?? null, // документ у Drive — джерело правди
          driveUrl: input.driveUrl ?? null,
          notes: input.notes ?? "",
          createdAt: now(), updatedAt: now(),
        };
        await s.put(COL.protocols, p.id, p);
        await audit(s, input.tool || "protocol_create", "protocol", p.id, `Створено протокол ${protocolLabel(p)}`, null, p);
        return p;
      });
    },

    async update(ref, patch) {
      return store.transaction(async (s) => {
        const before = await requireProtocol(s, ref);
        const after = structuredClone(before);
        for (const k of ["title", "status", "chair", "secretary", "notes", "suffix", "driveFileId", "driveUrl"]) {
          if (patch[k] !== undefined) after[k] = patch[k];
        }
        for (const k of ["present", "absent", "invited"]) if (patch[k]) after.attendees[k] = patch[k];
        if (patch.date) after.date = isoDate(patch.date);
        if (patch.number != null) after.number = patch.number;
        if (patch.year) after.year = patch.year;
        if (patch.number != null || patch.year || patch.suffix !== undefined) {
          const clash = (await allProtocols(s)).find((p) => p.id !== after.id && p.year === after.year && p.number === after.number && (p.suffix || "") === (after.suffix || ""));
          if (clash) throw new JournalError(`Номер ${after.number}${after.suffix || ""} у ${after.year} вже зайнятий протоколом від ${uaDate(clash.date)}.`);
        }
        after.updatedAt = now();
        await s.put(COL.protocols, after.id, after);
        await audit(s, "protocol_update", "protocol", after.id, `Змінено протокол ${protocolLabel(after)}`, before, after);
        return after;
      });
    },

    async addItem(ref, item, position) {
      return store.transaction(async (s) => {
        const before = await requireProtocol(s, ref);
        const after = structuredClone(before);
        const it = normalizeItem(item, "added");
        const at = position ? Math.min(Math.max(position - 1, 0), after.items.length) : after.items.length;
        after.items.splice(at, 0, it);
        after.updatedAt = now();
        if (it.memoItemId) await markMemoItem(s, it.memoItemId, { protocolId: after.id, itemId: it.id, status: "added" });
        await s.put(COL.protocols, after.id, after);
        await audit(s, "item_add", "protocol", after.id, `Додано питання «${it.title}» у протокол ${protocolLabel(after)} (позиція ${at + 1})`, before, after);
        return { protocol: after, item: it, position: at + 1 };
      });
    },

    async updateItem(ref, itemId, patch) {
      return store.transaction(async (s) => {
        const before = await requireProtocol(s, ref);
        const after = structuredClone(before);
        const i = findItem(after, itemId);
        for (const k of ["title", "heard", "spoke", "decided", "votes", "note"]) if (patch[k] !== undefined) after.items[i][k] = patch[k];
        after.updatedAt = now();
        await s.put(COL.protocols, after.id, after);
        await audit(s, "item_update", "protocol", after.id, `Змінено питання ${i + 1} у протоколі ${protocolLabel(after)}`, before, after);
        return after.items[i];
      });
    },

    async removeItem(ref, itemId) {
      return store.transaction(async (s) => {
        const before = await requireProtocol(s, ref);
        const after = structuredClone(before);
        const [it] = after.items.splice(findItem(after, itemId), 1);
        after.updatedAt = now();
        await s.put(COL.protocols, after.id, after);
        await audit(s, "item_remove", "protocol", after.id, `Вилучено питання «${it.title}» з протоколу ${protocolLabel(after)}`, before, after);
        return it;
      });
    },

    async moveItems(fromRef, itemIds, toRef, position) {
      return store.transaction(async (s) => {
        const fromBefore = await requireProtocol(s, fromRef);
        const toBefore = await requireProtocol(s, toRef);
        if (fromBefore.id === toBefore.id) {
          // Перестановка всередині одного протоколу.
          const after = structuredClone(fromBefore);
          const moving = itemIds.map((id) => after.items[findItem(after, id)]);
          after.items = after.items.filter((x) => !itemIds.includes(x.id));
          const at = position ? Math.min(position - 1, after.items.length) : after.items.length;
          after.items.splice(at, 0, ...moving);
          after.updatedAt = now();
          await s.put(COL.protocols, after.id, after);
          await audit(s, "items_move", "protocol", after.id, `Змінено порядок питань у протоколі ${protocolLabel(after)}`, fromBefore, after);
          return { from: after, to: after };
        }
        const from = structuredClone(fromBefore);
        const to = structuredClone(toBefore);
        const moving = itemIds.map((id) => ({ ...from.items[findItem(from, id)], origin: "moved", note: `Перенесено з протоколу ${protocolLabel(fromBefore)}` }));
        from.items = from.items.filter((x) => !itemIds.includes(x.id));
        const at = position ? Math.min(Math.max(position - 1, 0), to.items.length) : to.items.length;
        to.items.splice(at, 0, ...moving);
        from.updatedAt = to.updatedAt = now();
        for (const it of moving) if (it.memoItemId) await markMemoItem(s, it.memoItemId, { protocolId: to.id, itemId: it.id });
        await s.put(COL.protocols, from.id, from);
        await s.put(COL.protocols, to.id, to);
        const titles = moving.map((m) => `«${m.title}»`).join(", ");
        await audit(s, "items_move", "protocol", from.id, `Перенесено ${titles} до протоколу ${protocolLabel(to)}`, fromBefore, from);
        await audit(s, "items_move", "protocol", to.id, `Отримано ${titles} з протоколу ${protocolLabel(fromBefore)}`, toBefore, to);
        return { from, to };
      });
    },

    // ---- Доповідна записка ----
    async registerMemo({ title, date, sourceFileId, items }) {
      return store.transaction(async (s) => {
        const memo = {
          id: newId("me"),
          title, date: date ? isoDate(date) : null, sourceFileId: sourceFileId ?? null,
          items: items.map((it) => ({
            id: newId("mi"),
            text: it.text,
            year: it.year ?? null,
            expectedProtocolNumber: it.expectedProtocolNumber ?? null,
            expectedDate: it.expectedDate ? isoDate(it.expectedDate) : null,
            status: "open", protocolId: null, itemId: null,
          })),
          createdAt: now(),
        };
        await s.put(COL.memos, memo.id, memo);
        await audit(s, "memo_register", "memo", memo.id, `Зареєстровано доповідну «${title}» (${memo.items.length} питань)`, null, memo);
        return memo;
      });
    },

    async memoCoverage(memoId) {
      const memos = memoId ? [await store.get(COL.memos, memoId)] : await store.list(COL.memos);
      if (memoId && !memos[0]) throw new JournalError("Доповідну не знайдено.");
      const protocols = await allProtocols();
      return memos.map((m) => ({
        memoId: m.id, title: m.title,
        items: m.items.map((mi) => {
          const linked = mi.protocolId ? protocols.find((p) => p.id === mi.protocolId) : null;
          const candidates = linked ? [] : protocols
            .filter((p) => (!mi.year || p.year === mi.year) &&
              (mi.expectedProtocolNumber == null || p.number === mi.expectedProtocolNumber) &&
              (!mi.expectedDate || p.date === mi.expectedDate))
            .slice(0, 5)
            .map((p) => ({ protocolId: p.id, protocol: protocolLabel(p), items: p.items.map((it, i) => `${i + 1}. ${it.title}`) }));
          return {
            memoItemId: mi.id, text: mi.text, status: mi.status,
            expected: [mi.year, mi.expectedProtocolNumber != null ? `№ ${mi.expectedProtocolNumber}` : null, mi.expectedDate ? uaDate(mi.expectedDate) : null].filter(Boolean).join(", "),
            linkedTo: linked ? protocolLabel(linked) : null,
            candidates,
          };
        }),
      }));
    },

    async linkMemoItem(memoItemId, ref, itemId) {
      return store.transaction(async (s) => {
        const p = await requireProtocol(s, ref);
        findItem(p, itemId);
        const memo = await markMemoItem(s, memoItemId, { protocolId: p.id, itemId, status: "covered" });
        const after = structuredClone(p);
        after.items[findItem(after, itemId)].memoItemId = memoItemId;
        await s.put(COL.protocols, after.id, { ...after, _applying: true }); // лише зв'язок, документ не змінюється
        await audit(s, "memo_link_item", "memo", memo.id, `Питання доповідної пов'язано з протоколом ${protocolLabel(p)}`, null, null);
        return memo.items.find((x) => x.id === memoItemId);
      });
    },

    // ---- Витяги ----
    async registerExtract({ year, protocolNumber, suffix, date, item, sourceFileId }) {
      return store.transaction(async (s) => {
        const st = await settings(s);
        const d = isoDate(date);
        const y = year || academicYearOf(d, st.yearStartMonth);
        const existing = (await allProtocols(s)).find((p) => p.year === y && p.number === protocolNumber && (p.suffix || "") === (suffix || ""));
        const e = {
          id: newId("ex"), year: y, protocolNumber, suffix: suffix || "", date: d,
          item: normalizeItem(item, "extract"), sourceFileId: sourceFileId ?? null,
          protocolId: existing?.id ?? null, createdAt: now(),
        };
        await s.put(COL.extracts, e.id, e);
        await audit(s, "extract_register", "extract", e.id, `Зареєстровано витяг з протоколу № ${protocolNumber} від ${uaDate(d)}${existing ? "" : " (протоколу немає)"}`, null, e);
        return e;
      });
    },

    async listExtracts({ withoutProtocol } = {}) {
      const all = await store.list(COL.extracts);
      return all.filter((e) => !withoutProtocol || !e.protocolId).sort((a, b) => a.date.localeCompare(b.date));
    },

    async protocolFromExtract(extractId, extra = {}) {
      const e = await store.get(COL.extracts, extractId);
      if (!e) throw new JournalError("Витяг не знайдено.");
      if (e.protocolId) throw new JournalError("Для цього витягу протокол уже є.");
      const p = await this.create({
        ...extra,
        tool: "protocol_from_extract",
        origin: "from_extract",
        year: e.year, number: e.protocolNumber, suffix: e.suffix, date: e.date,
        items: [...(extra.itemsBefore ?? []), { ...e.item, origin: "extract", extractId: e.id }, ...(extra.itemsAfter ?? [])],
      });
      await store.transaction(async (s) => {
        const cur = await s.get(COL.extracts, e.id);
        await s.put(COL.extracts, e.id, { ...cur, protocolId: p.id });
      });
      return p;
    },

    async history({ entityId, limit = 50 } = {}) {
      const all = await store.list(COL.audit);
      return all.filter((a) => !entityId || a.entityId === entityId)
        .sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
    },

    // ---- Чернетки і застосування в Drive ----
    async pending() {
      return (await allProtocols()).filter((p) => p.dirty);
    },
    async discard(ref) {
      return store.transaction(async (s) => {
        const p = await requireProtocol(s, ref);
        if (!p.dirty) throw new JournalError("У цьому протоколі немає незастосованих правок.");
        if (!p.applied) {
          // Протокол ще жодного разу не записувався в Drive — скасування означає вилучення чернетки.
          await s.put(COL.protocols, p.id, { ...p, deleted: true, _applying: true });
          await audit(s, "changes_discard", "protocol", p.id, `Скасовано чернетку нового протоколу ${protocolLabel(p)}`, p, null);
          return null;
        }
        const restored = { ...p, ...structuredClone(p.applied), dirty: false, pendingSince: null, _applying: true };
        await s.put(COL.protocols, p.id, restored);
        await audit(s, "changes_discard", "protocol", p.id, `Скасовано правки протоколу ${protocolLabel(p)}`, p, restored);
        return restored;
      });
    },
    async rollback(ref) {
      return store.transaction(async (s) => {
        const p = await requireProtocol(s, ref);
        const prev = p.appliedHistory?.at(-1);
        if (!prev) throw new JournalError("Попередньої записаної редакції немає.");
        const { at, ...fields } = prev;
        const after = { ...p, ...structuredClone(fields), updatedAt: now() };
        await s.put(COL.protocols, p.id, after);
        await audit(s, "changes_rollback", "protocol", p.id, `Відкат протоколу ${protocolLabel(p)} до редакції від ${at}`, p, after);
        return { ...after, dirty: true };
      });
    },
    // Викликається після успішного запису в Drive.
    async markApplied(protocolId, fileId, fileUrl) {
      return store.transaction(async (s) => {
        const p = await s.get(COL.protocols, protocolId);
        const snapshot = Object.fromEntries(APPLIED_FIELDS.map((k) => [k, structuredClone(p[k])]));
        // Зберігаємо 10 попередніх записаних редакцій для відкату.
        const history = [...(p.appliedHistory ?? []), ...(p.applied ? [{ at: p.appliedAt, ...p.applied }] : [])].slice(-10);
        const after = { ...p, dirty: false, pendingSince: null, applied: snapshot, appliedAt: now(), appliedHistory: history, driveFileId: fileId, driveUrl: fileUrl ?? p.driveUrl ?? null, _applying: true };
        await s.put(COL.protocols, p.id, after);
        await audit(s, "changes_apply", "protocol", p.id, `Записано в Drive: протокол ${protocolLabel(p)}`, null, null);
        return after;
      });
    },
    // Протокол, проіндексований з наявного файлу в Drive: чернеткою не є.
    async markIndexed(protocolId, fileId, fileUrl) {
      return this.markApplied(protocolId, fileId, fileUrl);
    },

    // ---- Реєстр документів у Drive (усе, що не є протоколом: доповідні, витяги, вхідні) ----
    async registerDocument({ kind, title, date, fileId, url, protocolId, note }) {
      return store.transaction(async (s) => {
        const d = { id: newId("dc"), kind, title, date: date ? isoDate(date) : null, fileId, url: url ?? null, protocolId: protocolId ?? null, note: note ?? "", createdAt: now() };
        await s.put(COL.documents, d.id, d);
        await audit(s, "document_register", "document", d.id, `Зареєстровано документ «${title}» (${kind})`, null, d);
        return d;
      });
    },
    async listDocuments({ kind, protocolId } = {}) {
      return (await store.list(COL.documents)).filter((d) => (!kind || d.kind === kind) && (!protocolId || d.protocolId === protocolId))
        .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
    },

    // ---- Завдання ----
    async createTask({ title, details, protocolId, memoItemId, due }) {
      return store.transaction(async (s) => {
        if (protocolId) await requireProtocol(s, { protocolId });
        const t = { id: newId("tk"), title, details: details ?? "", protocolId: protocolId ?? null, memoItemId: memoItemId ?? null, due: due ? isoDate(due) : null, status: "open", createdAt: now(), createdBy: actor, doneAt: null, result: "" };
        await s.put(COL.tasks, t.id, t);
        await audit(s, "task_create", "task", t.id, `Нове завдання: ${title}`, null, t);
        return t;
      });
    },
    async listTasks({ status = "open", protocolId } = {}) {
      return (await store.list(COL.tasks)).filter((t) => (status === "all" || t.status === status) && (!protocolId || t.protocolId === protocolId))
        .sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999") || a.createdAt.localeCompare(b.createdAt));
    },
    async closeTask(taskId, result) {
      return store.transaction(async (s) => {
        const before = await s.get(COL.tasks, taskId);
        if (!before) throw new JournalError("Завдання не знайдено.");
        const after = { ...before, status: "done", doneAt: now(), result: result ?? "" };
        await s.put(COL.tasks, taskId, after);
        await audit(s, "task_close", "task", taskId, `Виконано: ${before.title}`, before, after);
        return after;
      });
    },

    // ---- Користувачі інтерфейсу ----
    async listUsers() { return store.list(COL.users); },
    async setUser(email, { role, name }) {
      const id = email.trim().toLowerCase();
      if (!["owner", "editor", "viewer"].includes(role)) throw new JournalError("Роль: owner, editor або viewer.");
      return store.transaction(async (s) => {
        const before = await s.get(COL.users, id);
        const after = { email: id, role, name: name ?? before?.name ?? "", addedAt: before?.addedAt ?? now() };
        await s.put(COL.users, id, after);
        await audit(s, "access_set", "user", id, `Доступ до інтерфейсу: ${id} — ${role}`, before, after);
        return after;
      });
    },
    async removeUser(email) {
      const id = email.trim().toLowerCase();
      return store.transaction(async (s) => {
        const before = await s.get(COL.users, id);
        if (!before) throw new JournalError("Такого користувача немає.");
        const owners = (await s.list(COL.users)).filter((u) => u.role === "owner");
        if (before.role === "owner" && owners.length < 2) throw new JournalError("Не можна вилучити останнього власника.");
        await s.del(COL.users, id);
        await audit(s, "access_remove", "user", id, `Вилучено доступ: ${id}`, before, null);
        return before;
      });
    },
  };

  async function markMemoItem(s, memoItemId, patch) {
    for (const m of await s.list(COL.memos)) {
      const i = m.items.findIndex((x) => x.id === memoItemId);
      if (i >= 0) {
        const memo = structuredClone(m);
        memo.items[i] = { ...memo.items[i], ...patch, status: patch.status || memo.items[i].status };
        await s.put(COL.memos, memo.id, memo);
        return memo;
      }
    }
    throw new JournalError("Питання доповідної не знайдено.");
  }
}

// «Коваленко Тетяна Василівна» → «Коваленко Т. В.»
export function shortName(full) {
  const [last, ...rest] = full.trim().split(/\s+/);
  return [last, rest.map((x) => `${x[0]}.`).join(" ")].filter(Boolean).join(" ");
}

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}
