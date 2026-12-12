// .docx з розкладки render.js. Шрифт і поля — типові для документів закладу (Times New Roman 14, поля 3/1.5/2/2 см).
import { Document, Packer, Paragraph, TextRun, AlignmentType } from "docx";
import { layout } from "./render.js";

const FONT = "Times New Roman";
const ALIGN = { center: AlignmentType.CENTER, left: AlignmentType.LEFT, justify: AlignmentType.JUSTIFIED };

const para = (b) => new Paragraph({
  alignment: ALIGN[b.align || "justify"],
  spacing: { after: b.after ?? 120, line: 300 },
  indent: b.indent ? { firstLine: 709 } : undefined,
  children: (b.runs ?? [{ text: b.text, bold: b.bold }]).map((r) => new TextRun({ text: r.text, bold: r.bold ?? b.bold, font: FONT, size: 28 })),
});

const pack = (blocks) => Packer.toBuffer(new Document({
  sections: [{ properties: { page: { margin: { top: 1134, bottom: 1134, left: 1701, right: 850 } } }, children: blocks.map(para) }],
}));

export const protocolDocx = (proto, settings, style) => pack(layout(proto, settings, style));

export function extractDocx(proto, itemId, settings, style) {
  if (!proto.items.some((x) => x.id === itemId)) throw new Error("Питання не знайдено в протоколі.");
  return pack(layout(proto, settings, style, { extractItemId: itemId }));
}

export function fileName(proto, kind = "protocol", item) {
  const date = proto.date.split("-").reverse().join(".");
  const base = `${proto.number}${proto.suffix || ""} від ${date}`;
  return kind === "extract" ? `Витяг з протоколу № ${base} (${item.title.slice(0, 40)}).docx` : `Протокол № ${base}.docx`;
}
