// Точкові правки наявного .docx: вставити нові абзаци й замінити фрагмент тексту в абзаці.
// Решта документа (XML, оформлення, нумерація, підписи) лишається байт у байт такою, як була.
// Абзаци нумеруються в порядку документа (зокрема в таблицях), так само їх показує paragraphs().
import JSZip from "jszip";

const DOC = "word/document.xml";

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const encode = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export class DocxEditError extends Error {}

// Межі абзаців <w:p>…</w:p> верхнього рівня (вкладені абзаци в написах входять до зовнішнього).
function paragraphSpans(xml) {
  const re = /<(\/?)w:p(?=[\s>\/])([^>]*?)(\/?)>/g;
  const spans = [];
  let depth = 0, start = -1, m;
  while ((m = re.exec(xml))) {
    const closing = m[1] === "/", selfClosing = m[3] === "/";
    if (!closing && selfClosing) { if (depth === 0) spans.push({ start: m.index, end: re.lastIndex }); continue; }
    if (!closing) { if (depth === 0) start = m.index; depth++; }
    else { depth--; if (depth === 0) spans.push({ start, end: re.lastIndex }); }
  }
  return spans;
}

// Текстові вузли абзацу з позиціями в XML: <w:t>, <w:tab/>, <w:br/>.
function textNodes(pXml) {
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:t(?:\s[^>]*)?\/>|<w:tab\/>|<w:br\/>|<w:cr\/>/g;
  const nodes = [];
  let m;
  while ((m = re.exec(pXml))) {
    if (m[0].startsWith("<w:tab")) nodes.push({ kind: "tab", text: "\t", start: m.index, end: re.lastIndex });
    else if (m[0].startsWith("<w:br") || m[0].startsWith("<w:cr")) nodes.push({ kind: "br", text: "\n", start: m.index, end: re.lastIndex });
    else if (m[1] === undefined) nodes.push({ kind: "t", text: "", start: m.index, end: re.lastIndex, inner: [re.lastIndex, re.lastIndex] });
    else {
      const innerStart = m.index + m[0].indexOf(">") + 1;
      nodes.push({ kind: "t", text: decode(m[1]), start: m.index, end: re.lastIndex, inner: [innerStart, innerStart + m[1].length] });
    }
  }
  return nodes;
}

const paraText = (pXml) => textNodes(pXml).map((n) => n.text).join("");
const isNumbered = (pXml) => /<w:numPr>/.test(pXml.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? "");

// Властивості першого й останнього текстового фрагмента (run) абзацу.
function runProps(pXml) {
  const runs = [...pXml.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)].filter((r) => /<w:t[\s>]/.test(r[1]));
  const rpr = (r) => r?.[1].match(/^\s*(<w:rPr>[\s\S]*?<\/w:rPr>)/)?.[1] ?? "";
  return { first: rpr(runs[0]), last: rpr(runs.at(-1)) };
}

function runXml(rPr, text) {
  return text.split("\n").map((line, li) => {
    const parts = line.split("\t").map((t, ti) => (ti ? "<w:tab/>" : "") + (t ? `<w:t xml:space="preserve">${encode(t)}</w:t>` : ""));
    return (li ? "<w:br/>" : "") + parts.join("");
  }).map((body) => `<w:r>${rPr}${body}</w:r>`).join("");
}

// Новий абзац з тим самим оформленням абзацу (відступи, інтервали, нумерація списку), що й зразок.
function cloneParagraph(sampleXml, { lead, text }) {
  const open = sampleXml.match(/^<w:p(?:\s[^>]*)?>/)?.[0] ?? "<w:p>";
  // paraId/textId мають бути унікальними — прибираємо, Word згенерує нові.
  const openClean = open.replace(/\s+w14:(paraId|textId)="[^"]*"/g, "").replace(/\s+w:rsid\w*="[^"]*"/g, "");
  const pPr = sampleXml.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
  const { first, last } = runProps(sampleXml);
  const runs = (lead ? runXml(first, lead) : "") + (text ? runXml(lead ? last : (first || last), text) : "");
  return `${openClean}${pPr}${runs}</w:p>`;
}

// Заміна фрагмента тексту в абзаці з урахуванням того, що він може бути розбитий на кілька run.
function replaceInParagraph(pXml, from, to) {
  const nodes = textNodes(pXml);
  const full = nodes.map((n) => n.text).join("");
  const at = full.indexOf(from);
  if (at < 0) throw new DocxEditError(`У абзаці немає тексту «${from}». Абзац: «${full.slice(0, 200)}»`);
  if (full.indexOf(from, at + 1) >= 0) throw new DocxEditError(`Текст «${from}» трапляється в абзаці кілька разів — уточніть фрагмент.`);
  let pos = 0, out = pXml, shift = 0, inserted = false;
  const end = at + from.length;
  for (const n of nodes) {
    const nStart = pos, nEnd = pos + n.text.length;
    pos = nEnd;
    if (nEnd <= at || nStart >= end) continue;
    if (n.kind !== "t") throw new DocxEditError(`Фрагмент «${from}» містить табуляцію або розрив рядка — вкажіть фрагмент без них.`);
    const keepBefore = n.text.slice(0, Math.max(0, at - nStart));
    const keepAfter = n.text.slice(Math.min(n.text.length, end - nStart));
    const newText = keepBefore + (inserted ? "" : to) + keepAfter;
    inserted = true;
    const [s, e] = n.inner;
    const tag = out.slice(n.start + shift, s + shift);
    const openTag = /xml:space=/.test(tag) ? tag : tag.replace(/^<w:t/, '<w:t xml:space="preserve"');
    const replacement = n.inner[0] === n.end ? `${openTag.replace(/\/>$/, ">")}${encode(newText)}</w:t>` : `${openTag}${encode(newText)}</w:t>`;
    out = out.slice(0, n.start + shift) + replacement + out.slice(n.end + shift);
    shift += replacement.length - (n.end - n.start);
  }
  return out;
}

export async function loadDocx(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const file = zip.file(DOC);
  if (!file) throw new DocxEditError("Це не документ Word (.docx): немає word/document.xml.");
  return { zip, xml: await file.async("string") };
}

export function paragraphs(xml) {
  return paragraphSpans(xml).map((s, i) => {
    const p = xml.slice(s.start, s.end);
    return { i, text: paraText(p), numbered: isNumbered(p) };
  });
}

// ops: { insertAfter: i, like: j, lead?, text, anchor? } або { replaceIn: i, from, to, anchor? }.
// Індекси — за початковим переліком абзаців. anchor — початок тексту абзацу для перевірки, що індекс не зсунувся.
export function applyOps(xml, ops) {
  const spans = paragraphSpans(xml);
  const P = (i) => {
    if (!Number.isInteger(i) || i < 0 || i >= spans.length) throw new DocxEditError(`Немає абзацу №${i} (у документі ${spans.length}).`);
    return xml.slice(spans[i].start, spans[i].end);
  };
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const check = (i, anchor) => {
    if (anchor && !norm(paraText(P(i))).startsWith(norm(anchor))) {
      throw new DocxEditError(`Абзац №${i} починається не з «${anchor}», а з «${norm(paraText(P(i))).slice(0, 80)}». Перечитайте doc_paragraphs.`);
    }
  };
  const replaced = new Map();
  const inserts = new Map();
  for (const op of ops) {
    if (op.replaceIn !== undefined) {
      check(op.replaceIn, op.anchor);
      const cur = replaced.get(op.replaceIn) ?? P(op.replaceIn);
      replaced.set(op.replaceIn, replaceInParagraph(cur, op.from, op.to));
    } else if (op.insertAfter !== undefined) {
      check(op.insertAfter, op.anchor);
      if (!op.text && !op.lead) throw new DocxEditError("Новий абзац без тексту.");
      const sample = P(op.like ?? op.insertAfter);
      if (!inserts.has(op.insertAfter)) inserts.set(op.insertAfter, []);
      inserts.get(op.insertAfter).push(cloneParagraph(sample, op));
    } else throw new DocxEditError("Невідома дія: потрібне insertAfter або replaceIn.");
  }
  let out = "", pos = 0;
  spans.forEach((s, i) => {
    out += xml.slice(pos, s.start) + (replaced.get(i) ?? xml.slice(s.start, s.end)) + (inserts.get(i)?.join("") ?? "");
    pos = s.end;
  });
  return out + xml.slice(pos);
}

// Порівняння переліків абзаців до і після: лише змінені й нові, з номером сусіднього абзацу.
export function paragraphDiff(before, after) {
  const a = before.map((p) => p.text), b = after.map((p) => p.text);
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { i++; j++; continue; }
    // Шукаємо, де послідовності знову збігаються (вставки йдуть блоками).
    let k = j;
    while (k < b.length && b[k] !== a[i]) k++;
    if (i < a.length && k < b.length && k > j) { for (; j < k; j++) out.push({ change: "+", after: i - 1, text: b[j] }); continue; }
    if (i < a.length && j < b.length) { out.push({ change: "~", paragraph: i, before: a[i], text: b[j] }); i++; j++; continue; }
    if (j < b.length) { out.push({ change: "+", after: i - 1, text: b[j++] }); continue; }
    out.push({ change: "-", paragraph: i, before: a[i++] });
  }
  return out;
}

export async function editDocx(buffer, ops) {
  const { zip, xml } = await loadDocx(buffer);
  const next = applyOps(xml, ops);
  zip.file(DOC, next);
  const out = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  return { buffer: out, diff: paragraphDiff(paragraphs(xml), paragraphs(next)), paragraphs: paragraphs(next) };
}
