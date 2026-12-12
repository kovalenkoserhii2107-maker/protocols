// Єдина розкладка протоколу/витягу за профілем стилю.
// З неї будується і .docx (docgen.js), і текстове прев'ю (preview.js), тож прев'ю = документ.
import { DEFAULT_STYLE } from "./journal.js";

const MONTHS = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];

export function formatDate(iso, fmt = "dd.mm.yyyy") {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (fmt.includes("MMMM")) return fmt.replace("yyyy", y).replace("MMMM", MONTHS[Number(m) - 1]).replace(/\bd\b/, String(Number(d))).replace("dd", d);
  return fmt.replace("dd", d).replace("mm", m).replace("yyyy", y);
}

const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
const lines = (s) => String(s || "").split(/\n+/).map((x) => x.trim()).filter(Boolean);

// Блок: { text, align: "center"|"left"|"justify", bold, indent, runs: [{text,bold}] }
export function layout(proto, settings, styleIn, { extractItemId } = {}) {
  const st = { ...DEFAULT_STYLE, ...(styleIn || {}) };
  const vars = {
    number: `${proto.number}${proto.suffix || ""}`, date: formatDate(proto.date, st.dateFormat),
    meetingTitle: proto.title || settings.meetingTitle, chair: proto.chair || "", secretary: proto.secretary || "",
    institution: settings.institution, faculty: settings.faculty, department: settings.department,
  };
  const out = [];
  const header = st.headerLines?.length ? st.headerLines.map((l) => fill(l, vars)) : [settings.institution, settings.faculty, settings.department].filter(Boolean).map((x) => x.toUpperCase());
  header.forEach((t) => out.push({ text: t, align: "center", bold: true, after: 0 }));
  if (header.length) out.push({ text: "" });

  const items = extractItemId ? proto.items.map((it, i) => ({ it, n: i + 1 })).filter((x) => x.it.id === extractItemId) : proto.items.map((it, i) => ({ it, n: i + 1 }));
  if (extractItemId) {
    out.push({ text: st.extractTitle, align: "center", bold: true }, { text: fill(st.extractSubtitle, vars), align: "center" });
  } else {
    out.push({ text: fill(st.titleTemplate, vars), align: "center", bold: true });
  }
  if (st.subtitleTemplate) out.push({ text: fill(st.subtitleTemplate, vars), align: "center" });

  const a = proto.attendees || {};
  const lab = (label, list) => list?.length && out.push({ runs: [{ text: `${label} `, bold: true }, { text: `${list.join(", ")}.` }] });
  lab(st.presentLabel, a.present);
  if (!extractItemId) { lab(st.absentLabel, a.absent); lab(st.invitedLabel, a.invited); }

  if (!extractItemId) {
    out.push({ text: st.agendaHeading, align: "center", bold: true });
    items.forEach(({ it, n }) => out.push({ text: `${n}. ${it.title}`, indent: true }));
  }
  for (const { it, n } of items) {
    const heard = lines(it.heard);
    out.push({ indent: true, runs: [{ text: `${n}. ${st.heardLabel} `, bold: true }, { text: heard[0] ?? it.title }] });
    heard.slice(1).forEach((t) => out.push({ text: t, indent: true }));
    if (it.spoke) out.push({ indent: true, runs: [{ text: `${st.spokeLabel} `, bold: true }, { text: lines(it.spoke).join(" ") }] });
    const dec = lines(it.decided);
    out.push({ indent: true, runs: [{ text: `${st.decidedLabel} `, bold: true }, { text: dec[0] ?? "" }] });
    dec.slice(1).forEach((t) => out.push({ text: t, indent: true }));
    if (it.votes) out.push({ text: fill(st.votesTemplate, { for: it.votes.for ?? 0, against: it.votes.against ?? 0, abstained: it.votes.abstained ?? 0 }), indent: true });
  }
  out.push({ text: "" });
  st.signatureLines.forEach((l) => out.push({ text: fill(l, vars), align: "left" }));
  if (extractItemId && st.extractFooter) out.push({ text: st.extractFooter, align: "left" });
  return out;
}

export const blockText = (b) => b.text ?? b.runs.map((r) => r.text).join("");
