// Пробний протокол, схожий на справжній: шапка, дата з табуляцією, автонумерований порядок денний,
// питання з жирними мітками, підписи в таблиці. Перевіряємо, що правка змінює лише потрібні абзаци.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, AlignmentType, LevelFormat, TabStopType } from "docx";
import mammoth from "mammoth";
import { loadDocx, paragraphs, editDocx } from "../src/docxedit.js";

const F = { font: "Times New Roman", size: 28 };
const p = (runs, opts = {}) => new Paragraph({ ...opts, children: runs.map((r) => (typeof r === "string" ? new TextRun({ text: r, ...F }) : new TextRun({ ...F, ...r }))) });

async function sample() {
  const doc = new Document({
    numbering: { config: [{ reference: "agenda", levels: [{ level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT }] }] },
    sections: [{ children: [
      p([{ text: "ПРОТОКОЛ № 22", bold: true }], { alignment: AlignmentType.CENTER }),
      p([{ text: "засідання кафедри психології та педагогіки" }], { alignment: AlignmentType.CENTER }),
      new Paragraph({ tabStops: [{ type: TabStopType.RIGHT, position: 9000 }], children: [new TextRun({ text: "26 листопада 2025 року", ...F }), new TextRun({ text: "\tм. Одеса", ...F })] }),
      p([{ text: "Головуюча: ", bold: true }, "завідувач кафедри, доктор психологічних наук, професор Бабчук О."]),
      p([{ text: "Секретар: ", bold: true }, "доцент кафедри Байдан О."]),
      p([{ text: "Присутні: ", bold: true }, "професор кафедри Пасько О., доцент кафедри Жук Н."]),
      p([{ text: "ПОРЯДОК ДЕННИЙ:", bold: true }], { alignment: AlignmentType.CENTER }),
      p(["Про стан виконання індивідуальних планів."], { numbering: { reference: "agenda", level: 0 } }),
      p(["Різне."], { numbering: { reference: "agenda", level: 0 } }),
      p([{ text: "1. СЛУХАЛИ: ", bold: true }, "Пасько О. про стан ", "виконання індивідуальних планів."]),
      p([{ text: "ВИСТУПИЛИ: ", bold: true }, "Жук Н., яка зазначила, що плани виконуються."]),
      p([{ text: "УХВАЛИЛИ: ", bold: true }, "1. Інформацію взяти до відома."]),
      p([{ text: "2. СЛУХАЛИ: ", bold: true }, "Різне. 2.1. Про графік чергувань."]),
      p([{ text: "УХВАЛИЛИ: ", bold: true }, "2.1. Затвердити графік."]),
      new Table({ rows: [new TableRow({ children: [new TableCell({ children: [p(["Головуюча"])] }), new TableCell({ children: [p(["Олена БАБЧУК"])] })] })] }),
    ] }],
  });
  return Packer.toBuffer(doc);
}

test("правка вставляє питання і не змінює решту документа", async () => {
  const buf = await sample();
  const { xml } = await loadDocx(buf);
  const before = paragraphs(xml);
  const idx = (start) => before.findIndex((x) => x.text.startsWith(start));
  assert.equal(before[idx("26 листопада")].text, "26 листопада 2025 року\tм. Одеса");
  assert.ok(before[idx("Про стан")].numbered);

  const heading = idx("ПОРЯДОК ДЕННИЙ"), firstAgenda = idx("Про стан"), heard1 = idx("1. СЛУХАЛИ"), spoke1 = idx("ВИСТУПИЛИ"), decided1 = idx("УХВАЛИЛИ: 1."), heard2 = idx("2. СЛУХАЛИ"), decided2 = idx("УХВАЛИЛИ: 2.1");
  const ops = [
    // Нове питання першим у порядку денному (автонумерація перенумерує решту сама).
    { insertAfter: heading, like: firstAgenda, text: "Про пропозиції кафедри до плану НДР на 2026 рік.", anchor: "ПОРЯДОК" },
    // Розділи нового питання перед колишнім першим.
    { insertAfter: idx("Різне."), like: heard1, lead: "1. СЛУХАЛИ: ", text: "Завідувача кафедри Бабчук Олену про пропозиції до плану НДР." },
    { insertAfter: idx("Різне."), like: spoke1, lead: "ВИСТУПИЛИ: ", text: "Завідувач кафедри Бабчук Олена, яка зазначила…" },
    { insertAfter: idx("Різне."), like: decided1, lead: "УХВАЛИЛИ: ", text: "1. Інформацію взяти до відома.\n2. Подати пропозиції." },
    // Перенумерація наявних пунктів (у тексті — літерні номери).
    { replaceIn: heard1, from: "1. СЛУХАЛИ", to: "2. СЛУХАЛИ", anchor: "1. СЛУХАЛИ" },
    { replaceIn: heard2, from: "2. СЛУХАЛИ", to: "3. СЛУХАЛИ" },
    { replaceIn: heard2, from: "2.1.", to: "3.1." },
    { replaceIn: decided2, from: "2.1.", to: "3.1." },
    // Фрагмент, розбитий на два фрагменти тексту (run).
    { replaceIn: heard1, from: "стан виконання", to: "стан  виконання" },
  ];
  const res = await editDocx(buf, ops);
  const after = res.paragraphs.map((x) => x.text);
  assert.equal(after.length, before.length + 4);
  assert.ok(after.includes("Про пропозиції кафедри до плану НДР на 2026 рік."));
  assert.equal(after[heading + 1], "Про пропозиції кафедри до плану НДР на 2026 рік.");
  assert.ok(res.paragraphs[heading + 1].numbered, "новий пункт порядку денного в тому самому списку");
  assert.ok(after.includes("2. СЛУХАЛИ: Пасько О. про стан  виконання індивідуальних планів."));
  assert.ok(after.includes("3. СЛУХАЛИ: Різне. 3.1. Про графік чергувань."));
  assert.ok(after.includes("УХВАЛИЛИ: 3.1. Затвердити графік."));
  assert.ok(after.includes("УХВАЛИЛИ: 1. Інформацію взяти до відома.\n2. Подати пропозиції."));

  // Усі незмінені абзаци — байт у байт ті самі; шапка, дата, присутні й підписи на місці.
  const { xml: newXml } = await loadDocx(res.buffer);
  const spans = (x) => x.match(/<w:p(?=[\s>])[\s\S]*?<\/w:p>/g);
  const untouched = spans(xml).filter((_, i) => ![heard1, heard2, decided2].includes(i));
  for (const pxml of untouched) assert.ok(newXml.includes(pxml), "абзац змінився: " + pxml.slice(0, 120));
  for (const t of ["26 листопада 2025 року\tм. Одеса", "Головуюча: завідувач кафедри, доктор психологічних наук, професор Бабчук О.", "Секретар: доцент кафедри Байдан О.", "Олена БАБЧУК"]) assert.ok(after.includes(t));

  // Жирна мітка — як у зразку, текст — звичайний.
  const newHeard = spans(newXml).find((x) => x.includes("пропозиції до плану НДР"));
  assert.match(newHeard, /<w:b\/>[\s\S]*1\. СЛУХАЛИ: /);
  assert.doesNotMatch(newHeard.split("1. СЛУХАЛИ: ")[1], /<w:b\/>/);

  // Файл читається.
  const text = (await mammoth.extractRawText({ buffer: res.buffer })).value;
  assert.match(text, /плану НДР на 2026 рік/);
});

test("правка з неправильним номером абзацу не проходить", async () => {
  const buf = await sample();
  await assert.rejects(editDocx(buf, [{ insertAfter: 0, text: "x", anchor: "Присутні" }]), /починається не з/);
  await assert.rejects(editDocx(buf, [{ replaceIn: 3, from: "немає такого", to: "y" }]), /немає тексту/);
});
