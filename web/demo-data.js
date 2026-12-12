// Вигадані дані для демо-режиму інтерфейсу. Жодних справжніх людей чи протоколів.
export function demoData() {
  const it = (title, decided, extra = {}) => ({ id: Math.random().toString(36).slice(2), title, heard: "", spoke: "", decided, votes: { for: 9, against: 0, abstained: 0 }, origin: "original", ...extra });
  const pr = (id, year, number, date, items, extra = {}) => ({ id, year, number, suffix: "", date, title: "засідання кафедри", status: "final", origin: "imported", attendees: { present: ["Іваненко І. І.", "Петренко П. П.", "Сидоренко С. С."], absent: [] }, chair: "Іваненко І. І.", secretary: "Петренко П. П.", items, ...extra });
  return {
    protocols: [
      pr("p1", "2025/2026", 1, "2025-08-29", [it("Про затвердження плану роботи кафедри", "Затвердити план роботи."), it("Про розподіл навчального навантаження", "Затвердити розподіл.")]),
      pr("p2", "2025/2026", 2, "2025-09-25", [it("Про теми курсових робіт", "Затвердити теми.")]),
      pr("p3", "2025/2026", 4, "2025-11-27", [it("Про результати атестації", "Взяти до відома."), it("Різне", "", { origin: "added", note: "дописано за доповідною" })], { dirty: true }),
      pr("p4", "2024/2025", 1, "2024-08-30", [it("Про план роботи", "Затвердити.")], { origin: "from_extract" }),
    ],
    memos: [{ id: "m1", title: "Доповідна записка до ректора", date: "2025-12-01", items: [
      { id: "mi1", text: "Про розподіл навчального навантаження", year: "2025/2026", expectedProtocolNumber: 1, status: "covered", protocolId: "p1" },
      { id: "mi2", text: "Про підготовку до акредитації", year: "2025/2026", expectedProtocolNumber: 2, status: "open", protocolId: null },
    ] }],
    extracts: [{ id: "e1", year: "2025/2026", protocolNumber: 3, suffix: "", date: "2025-10-30", item: { title: "Про розподіл навантаження на II семестр" }, protocolId: null }],
    documents: [{ id: "d1", kind: "memo", title: "Доповідна записка до ректора", date: "2025-12-01" }],
    tasks: [{ id: "t1", title: "Дописати питання з доповідної в протокол № 2", details: "", status: "open", due: "2025-12-20", createdAt: "2025-12-02" }],
    people: [
      { id: "u1", fullName: "Іваненко Іван Іванович", position: "завідувач кафедри", roles: ["head", "member"] },
      { id: "u2", fullName: "Петренко Петро Петрович", position: "доцент", roles: ["secretary", "member"] },
      { id: "u3", fullName: "Сидоренко Сидір Сидорович", position: "професор", roles: ["member", "speaker"] },
    ],
    audit: [{ at: "2025-12-02T10:00:00Z", actor: "Секретар", summary: "Додано питання «Різне» у протокол № 4 від 27.11.2025" }],
    users: [{ email: "demo@example.com", role: "owner" }],
    settings: {}, drive: null,
  };
}
