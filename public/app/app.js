// Інтерфейс журналу протоколів: перегляд, пошук, зведення, реєстри, завдання, зміни.
// Лише перегляд. Дані змінює Claude у чаті секретаря. Вхід через Google, сесія — кука сервера.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ua = (iso) => (iso ? String(iso).slice(0, 10).split("-").reverse().join(".") : "");
const label = (p) => `№ ${p.number}${p.suffix || ""} від ${ua(p.date)}`;
const ORIGIN = { imported: "з Диска", created: "новий", from_extract: "з витягу" };
const ROLE = { head: "голова", secretary: "секретар", member: "член кафедри", speaker: "доповідач", guest: "запрошений" };
const safeUrl = (u) => (/^https:\/\//.test(String(u || "")) ? u : "");

const state = { data: null, me: null, role: null, tab: "journal", filters: {}, moreOpen: false, idx: null };

function normalize(data) {
  data.protocols = (data.protocols || []).map((p) => ({ ...p, items: p.items || [] })).sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.number - a.number);
  for (const k of ["memos", "extracts", "documents", "tasks", "people", "audit", "users", "sheets"]) data[k] = data[k] || [];
  data.memos.forEach((m) => (m.items = m.items || []));
  state.idx = buildIndex(data);
  return data;
}

// ---------------- Вхід ----------------
async function start() {
  const denied = new URLSearchParams(location.hash.slice(1)).get("denied");
  const demo = new URLSearchParams(location.search).has("demo");
  const r = await fetch(demo ? "/app/demo.json" : "/api/view/data", { credentials: "same-origin", cache: "no-store" });
  if (r.status === 401) {
    $("#login").hidden = false;
    if (denied !== null) $("#login-msg").textContent = `Акаунт ${denied || "Google"} не має доступу до журналу. Увійдіть іншим акаунтом або попросіть власника додати цей.`;
    return;
  }
  if (!r.ok) throw new Error(`сервер відповів ${r.status}`);
  state.data = normalize(await r.json());
  state.me = state.data.me; state.role = state.me.role;
  $("#who").innerHTML = state.data.demo ? `<span class="chip warn">демо-дані</span>` : `<span class="email">${esc(state.me.email)}</span><a class="btn" href="/api/view/logout">Вийти</a>`;
  showMain();
}

function showMain() {
  $("#login").hidden = true;
  $("#main").hidden = false;
  document.querySelectorAll("[data-owner]").forEach((el) => (el.hidden = state.role !== "owner"));
  $("#tabs").onclick = (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b) return;
    state.tab = b.dataset.tab;
    document.querySelectorAll("#tabs button").forEach((x) => x.classList.toggle("active", x === b));
    render();
  };
  const fromHash = new URLSearchParams(location.hash.slice(1));
  for (const k of ["year", "q"]) if (fromHash.get(k)) state.filters[k] = fromHash.get(k);
  if (fromHash.get("number")) state.filters.q = fromHash.get("number");
  render();
}

// ---------------- Вкладки ----------------
const views = {
  journal() {
    const d = state.data, f = state.filters;
    const years = [...new Set(d.protocols.map((p) => String(p.year)))].sort().reverse();
    const count = (fn) => d.protocols.filter(fn).length;
    const seg = (name, opts) => `<div class="seg" role="group">${opts.map(([v, t, n]) => `<button type="button" data-f="${name}" data-v="${esc(v)}" class="${(f[name] || "") === v ? "on" : ""}">${esc(t)}${n != null ? ` <i>${n}</i>` : ""}</button>`).join("")}</div>`;
    const active = ["q", "year", "state", "from", "to"].filter((k) => f[k]).length + (f.sort && f.sort !== "date" ? 1 : 0);
    return `
      <div class="card fbar" id="filters">
        <input name="q" type="search" placeholder="Пошук: номер, питання, рішення" value="${esc(f.q || "")}" autocomplete="off">
        ${years.length > 1 ? seg("year", [["", "Усі роки"], ...years.map((y) => [y, y, count((p) => String(p.year) === y)])]) : ""}
        ${seg("state", [["", "Усі"], ["dirty", "Правки не записані", count((p) => p.dirty)], ["tasks", "Є доручення", count((p) => (state.idx.tasks.get(p.id) || 0) > 0)], ["nofile", "Без файлу", count((p) => !p.driveUrl && !p.driveFileId)]])}
        <details id="more" ${state.moreOpen ? "open" : ""}><summary>Ще фільтри і порядок${active ? ` · активних: ${active}` : ""}</summary>
          <div class="more">
            <label>Засідання від<input type="date" name="from" value="${esc(f.from || "")}"></label>
            <label>до<input type="date" name="to" value="${esc(f.to || "")}"></label>
            <label>Порядок<select name="sort"><option value="date">спершу новіші засідання</option><option value="date-asc" ${f.sort === "date-asc" ? "selected" : ""}>спершу давніші засідання</option><option value="changed" ${f.sort === "changed" ? "selected" : ""}>за останньою зміною</option></select></label>
            ${active ? `<button type="button" id="reset">Скинути все</button>` : ""}
          </div>
        </details>
      </div>
      <div id="results">${journalResults()}</div>`;
  },

  stats() {
    const d = state.data;
    const byYear = groupBy(d.protocols, (p) => p.year);
    const memoItems = d.memos.flatMap((m) => m.items);
    const covered = memoItems.filter((x) => x.status !== "open").length;
    const noProto = d.extracts.filter((e) => !e.protocolId).length;
    const drafts = d.protocols.filter((p) => p.dirty).length;
    const open = d.tasks.filter((t) => t.status === "open").length;
    const maxN = Math.max(1, ...[...byYear.values()].map((x) => x.length));
    return `
      <div class="grid">
        <div class="stat"><b>${d.protocols.length}</b><span>протоколів у журналі</span></div>
        <div class="stat"><b>${d.protocols.reduce((s, p) => s + p.items.length, 0)}</b><span>питань порядку денного</span></div>
        <div class="stat"><b>${memoItems.length ? Math.round((covered / memoItems.length) * 100) : 0}%</b><span>питань доповідних є в протоколах (${covered} з ${memoItems.length})</span></div>
        <div class="stat"><b>${noProto}</b><span>витягів без протоколу</span></div>
        <div class="stat"><b>${drafts}</b><span>протоколів з незаписаними правками</span></div>
        <div class="stat"><b>${open}</b><span>відкритих завдань</span></div>
      </div>
      <div class="card"><h3>Протоколи за роками</h3>
        <table>${[...byYear.entries()].sort().reverse().map(([y, ps]) => {
          const nums = ps.map((p) => p.number); const max = Math.max(...nums);
          const gaps = []; for (let n = 1; n < max; n++) if (!nums.includes(n)) gaps.push(n);
          return `<tr><td class="nw">${esc(y)}</td><td style="width:45%"><div class="bar"><i style="width:${(ps.length / maxN) * 100}%"></i></div></td><td>${ps.length}</td><td class="muted">${gaps.length ? `пропущено № ${ranges(gaps)}` : "без пропусків"}</td></tr>`;
        }).join("")}</table>
      </div>`;
  },

  memos() {
    const d = state.data;
    if (!d.memos.length) return `<div class="empty">Доповідних ще немає. Їх реєструє Claude, коли секретар надсилає доповідну в чат.</div>`;
    const byId = new Map(d.protocols.map((p) => [p.id, p]));
    return d.memos.map((m) => `<div class="card"><h3>${esc(m.title)}${m.date ? ` від ${ua(m.date)}` : ""}</h3><table>
      ${m.items.map((mi) => `<tr><td>${esc(mi.text)}<div class="muted">${[mi.year, mi.expectedProtocolNumber ? `очікується в № ${mi.expectedProtocolNumber}` : ""].filter(Boolean).map(esc).join(", ")}</div></td>
      <td>${mi.status === "open" ? `<span class="chip bad">немає в протоколі</span>` : `<span class="chip ok">${mi.status === "added" ? "дописано" : "є"}</span><div class="s">${byId.get(mi.protocolId) ? esc(label(byId.get(mi.protocolId))) : ""}</div>`}</td></tr>`).join("")}
    </table></div>`).join("");
  },

  extracts() {
    const d = state.data;
    if (!d.extracts.length) return `<div class="empty">Витягів ще немає.</div>`;
    return `<div class="list">${d.extracts.sort((a, b) => String(b.date).localeCompare(String(a.date))).map((e) => `
      <div class="row"><div><div class="t">Витяг з протоколу № ${esc(e.protocolNumber)}${esc(e.suffix || "")} від ${ua(e.date)}</div><div class="s">${esc(e.item?.title)}</div></div>
      <div class="chips">${e.protocolId ? `<span class="chip ok">протокол є</span>` : `<span class="chip bad">протоколу немає</span>`}</div></div>`).join("")}</div>`;
  },

  docs() {
    const d = state.data;
    const KIND = { memo: "доповідна", extract: "витяг", incoming: "вхідний", protocol: "протокол" };
    return `${driveCard()}<div class="list">${d.documents.map((x) => `
      <div class="row"><div><div class="t">${safeUrl(x.url) ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</div><div class="s">${esc(KIND[x.kind] || x.kind)}${x.date ? ` · ${ua(x.date)}` : ""}</div></div></div>`).join("") || `<div class="empty">Документів ще немає.</div>`}</div>`;
  },

  tasks() {
    const d = state.data;
    const list = [...d.tasks].sort((a, b) => (a.status === b.status ? (a.due || "9").localeCompare(b.due || "9") : a.status === "open" ? -1 : 1));
    return `<div class="list">${list.map((t) => `<div class="row"><div><div class="t">${esc(t.title)}</div><div class="s">${esc(t.details)}${t.result ? ` · ${esc(t.result)}` : ""}</div></div>
      <div class="chips">${t.due ? `<span class="chip">до ${ua(t.due)}</span>` : ""}<span class="chip ${t.status === "open" ? "warn" : "ok"}">${t.status === "open" ? "відкрите" : "виконане"}</span></div></div>`).join("") || `<div class="empty">Завдань немає. Їх ставить секретар у чаті з Claude.</div>`}</div>`;
  },

  people() {
    const d = state.data;
    return `<div class="card"><table><tr><th>ПІБ</th><th>Посада</th><th>Ролі</th></tr>${d.people.filter((p) => p.active !== false).sort((a, b) => String(a.fullName || "").localeCompare(String(b.fullName || ""), "uk")).map((p) => `
      <tr><td>${esc(p.fullName)}<div class="muted">${esc([p.degree, p.title].filter(Boolean).join(", "))}</div></td><td>${esc(p.position)}</td><td>${(p.roles || []).map((r) => `<span class="chip">${esc(ROLE[r] || r)}</span>`).join(" ")}</td></tr>`).join("")}</table>
      <p class="muted">Довідник веде Claude у чаті секретаря; звідси беруться голова, секретар і присутні.</p></div>`;
  },

  history() {
    return `<div class="card"><table>${state.data.audit.slice(0, 200).map((a) => `<tr><td class="muted" style="white-space:nowrap">${esc(new Date(a.at).toLocaleString("uk-UA"))}</td><td>${esc(a.actor)}</td><td>${esc(a.summary)}</td></tr>`).join("") || `<tr><td class="empty">Змін ще немає.</td></tr>`}</table></div>`;
  },

  access() {
    if (state.role !== "owner") return "";
    const RL = { owner: "власник", editor: "редактор", viewer: "перегляд" };
    return `<div class="card"><h3>Хто ще може входити</h3><table>${state.data.users.map((u) => `<tr><td>${esc(u.email)}</td><td>${esc(RL[u.role] || u.role)}</td></tr>`).join("") || `<tr><td class="muted">Крім власників, нікого.</td></tr>`}</table>
      <p class="muted">Доступ додає або забирає Claude у чаті секретаря.</p></div>`;
  },

  registers() {
    const d = state.data;
    return `<div class="card"><h3>Реєстри в Google Таблицях</h3>${d.sheetsError ? `<p class="muted">${esc(d.sheetsError)}</p>` : ""}
      <div class="list">${d.sheets.map((x) => `<div class="row"><div><div class="t">${safeUrl(x.url) ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name)}</a>` : esc(x.name)}</div><div class="s">змінено ${ua(x.modifiedTime)}</div></div></div>`).join("") || `<div class="empty">Таблиць на Диску не знайдено.</div>`}</div></div>`;
  },
};

function driveCard() {
  const dr = state.data.drive;
  return `<div class="card"><h3>Google Диск</h3>
    ${dr?.connected ? `<p>Підключено: ${esc(dr.email)}${dr.scope === "drive" ? ", доступ до всього Диска" : ""}${dr.connectedAt ? ` (з ${ua(dr.connectedAt)})` : ""}.</p>` : `<p>Диск ще не підключено.</p>`}
    <p class="muted">Підключення Диска: <a href="/connect">сторінка підключення</a>.</p></div>`;
}


// ---------------- Список протоколів ----------------
const MONTHS = ["січ", "лют", "бер", "кві", "тра", "чер", "лип", "сер", "вер", "жов", "лис", "гру"];
const WEEKDAYS = ["неділя", "понеділок", "вівторок", "середа", "четвер", "пʼятниця", "субота"];
const when = (iso) => { if (!iso) return ""; const t = new Date(iso); return `${ua(iso)} о ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; };
const plural = (n, one, few, many) => { const m10 = n % 10, m100 = n % 100; return `${n} ${m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? few : many}`; };

function buildIndex(d) {
  const last = new Map(), tasks = new Map(), extracts = new Map();
  for (const a of d.audit) if (a.entityId && (!last.has(a.entityId) || String(a.at) > String(last.get(a.entityId).at))) last.set(a.entityId, a);
  for (const t of d.tasks) if (t.protocolId && t.status === "open") tasks.set(t.protocolId, (tasks.get(t.protocolId) || 0) + 1);
  for (const e of d.extracts) if (e.protocolId) extracts.set(e.protocolId, (extracts.get(e.protocolId) || 0) + 1);
  return { last, tasks, extracts };
}
const lastChange = (p) => state.idx.last.get(p.id) || (p.updatedAt ? { at: p.updatedAt, summary: "" } : null);

function journalResults() {
  const d = state.data, f = state.filters;
  let list = d.protocols;
  if (f.year) list = list.filter((p) => String(p.year) === f.year);
  if (f.from) list = list.filter((p) => p.date >= f.from);
  if (f.to) list = list.filter((p) => p.date <= f.to);
  if (f.state === "dirty") list = list.filter((p) => p.dirty);
  if (f.state === "tasks") list = list.filter((p) => (state.idx.tasks.get(p.id) || 0) > 0);
  if (f.state === "nofile") list = list.filter((p) => !p.driveUrl && !p.driveFileId);
  if (f.q) {
    const q = f.q.trim().toLowerCase().replace(/^№\s*/, "");
    list = list.filter((p) => `${p.number}${p.suffix || ""}` === q || ua(p.date).includes(q) || [p.title, p.notes, ...p.items.flatMap((it) => [it.title, it.heard, it.spoke, it.decided])].join(" ").toLowerCase().includes(q));
  }
  if (f.sort === "date-asc") list = [...list].reverse();
  if (f.sort === "changed") list = [...list].sort((a, b) => String(lastChange(b)?.at || "").localeCompare(String(lastChange(a)?.at || "")));
  if (!list.length) return `<div class="empty">Нічого не знайдено</div>`;
  const grouped = !f.sort || f.sort === "date" || f.sort === "date-asc";
  let html = `<p class="muted found">Знайдено: ${plural(list.length, "протокол", "протоколи", "протоколів")}</p>`;
  let year = null;
  for (const p of list) {
    if (grouped && String(p.year) !== year) { year = String(p.year); html += `<h4 class="ygroup">${esc(year)}</h4>`; }
    html += protocolCard(p);
  }
  return html;
}

function protocolCard(p) {
  const [y, m, dd] = String(p.date || "").split("-");
  const wd = p.date ? WEEKDAYS[new Date(`${p.date}T12:00:00`).getDay()] : "";
  const lc = lastChange(p);
  const tasks = state.idx.tasks.get(p.id) || 0, ex = state.idx.extracts.get(p.id) || 0;
  const hasFile = p.driveUrl || p.driveFileId;
  const chips = [
    p.dirty ? `<span class="chip warn">правки не записані${p.pendingSince ? ` з ${ua(p.pendingSince)}` : ""}</span>` : "",
    hasFile ? `<span class="chip ok">у Диску</span>` : `<span class="chip bad">без файлу</span>`,
    tasks ? `<span class="chip warn">${plural(tasks, "доручення", "доручення", "доручень")}</span>` : "",
    ex ? `<span class="chip">${plural(ex, "витяг", "витяги", "витягів")}</span>` : "",
    ["signed", "final", "approved"].includes(p.status) ? `<span class="chip ok">підписано</span>` : "",
    p.origin === "from_extract" ? `<span class="chip">відновлено з витягу</span>` : p.origin === "created" ? `<span class="chip">створено в журналі</span>` : "",
  ].join("");
  const items = p.items.slice(0, 2).map((it) => `<li>${esc(it.title)}</li>`).join("");
  const present = p.attendees?.present?.length;
  return `<button class="pcard" data-open="${esc(p.id)}">
    <div class="pdate"><b>${esc(String(+dd || ""))}</b><span>${esc(MONTHS[+m - 1] || "")}</span><span>${esc(y || "")}</span></div>
    <div class="pbody">
      <div class="ptitle">Протокол № ${esc(p.number)}${esc(p.suffix || "")} <span class="muted">· ${esc(wd)}</span></div>
      <div class="psub">${plural(p.items.length, "питання", "питання", "питань")}${present ? ` · присутні ${present}` : ""}</div>
      ${items ? `<ol class="pitems">${items}</ol>${p.items.length > 2 ? `<div class="psub">і ще ${p.items.length - 2}</div>` : ""}` : ""}
      ${lc ? `<div class="pchange">Змінено ${esc(when(lc.at))}${lc.summary ? `: ${esc(lc.summary)}` : ""}</div>` : ""}
      <div class="chips">${chips}</div>
    </div>
  </button>`;
}

// ---------------- Перегляд протоколу ----------------
function openProtocol(id) {
  const p = state.data.protocols.find((x) => x.id === id);
  if (!p) return;
  const a = p.attendees || {};
  $("#protocol-body").innerHTML = `<div class="doc">
    <h3>ПРОТОКОЛ ${esc(label(p))}</h3><p class="muted" style="text-align:center">${esc(p.title)} · ${esc(p.year)}</p>
    ${p.dirty ? `<p class="chip warn">Є правки, ще не записані в Drive</p>` : ""}
    ${safeUrl(p.driveUrl) ? `<p><a href="${esc(p.driveUrl)}" target="_blank" rel="noopener">Відкрити документ у Google Диску</a></p>` : ""}
    ${a.present?.length ? `<p><span class="lbl">Присутні:</span> ${esc(a.present.join(", "))}</p>` : ""}
    ${a.absent?.length ? `<p><span class="lbl">Відсутні:</span> ${esc(a.absent.join(", "))}</p>` : ""}
    <p class="lbl">Порядок денний</p><ol>${p.items.map((it) => `<li>${esc(it.title)}</li>`).join("")}</ol>
    ${p.items.map((it, i) => `<div class="item"><p><span class="lbl">${i + 1}. СЛУХАЛИ:</span> ${esc(it.heard || it.title)}</p>${it.spoke ? `<p><span class="lbl">ВИСТУПИЛИ:</span> ${esc(it.spoke)}</p>` : ""}<p><span class="lbl">УХВАЛИЛИ:</span> ${esc(it.decided)}</p>${it.votes ? `<p class="muted">«за» – ${it.votes.for}, «проти» – ${it.votes.against}, «утрималися» – ${it.votes.abstained}</p>` : ""}${it.origin === "moved" || it.origin === "added" ? `<p class="muted">${esc(it.note || "додано пізніше")}</p>` : ""}</div>`).join("")}
    <p>Голова засідання: ${esc(p.chair)}<br>Секретар: ${esc(p.secretary)}</p></div>`;
  $("#protocol-dialog").showModal();
}

// ---------------- Рендер і події ----------------
function render() {
  $("#view").innerHTML = views[state.tab]();
  const filters = $("#filters");
  if (filters) {
    const refresh = () => { $("#results").innerHTML = journalResults(); bind(); };
    filters.oninput = (e) => { if (!e.target.name) return; state.filters[e.target.name] = e.target.value; e.target.name === "q" ? refresh() : render(); };
    filters.onclick = (e) => {
      const b = e.target.closest("button[data-f]");
      if (b) { state.filters[b.dataset.f] = b.dataset.v; render(); return; }
      if (e.target.id === "reset") { state.filters = {}; render(); }
    };
    $("#more").ontoggle = () => (state.moreOpen = $("#more").open);
  }
  bind();
}

function bind() {
  $("#view").querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => openProtocol(b.dataset.open)));
}

function ranges(nums) {
  const out = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i; while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    out.push(j > i + 1 ? `${nums[i]}–${nums[j]}` : j === i + 1 ? `${nums[i]}, ${nums[j]}` : `${nums[i]}`); i = j;
  }
  return out.join(", ");
}

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}

// ---------------- Встановлення як застосунок ----------------
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
if (standalone) document.documentElement.classList.add("standalone");
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/app/sw.js", { scope: "/app/" }).catch(() => {});
let installEvent = null;
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); installEvent = e;
  const b = $("#btn-install"); b.hidden = false;
  b.onclick = async () => { b.hidden = true; await installEvent.prompt(); installEvent = null; };
});
addEventListener("appinstalled", () => { $("#btn-install").hidden = true; });
(function iosHint() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!ios || standalone || localStorage.getItem("kp-ios-hint") === "off") return;
  const box = $("#install-hint");
  box.innerHTML = `<p>Щоб журнал відкривався як застосунок: натисніть <b>Поділитися</b> внизу Safari, потім <b>На екран «Додому»</b>.</p><button id="hint-off">Зрозуміло</button>`;
  box.hidden = false;
  $("#hint-off").onclick = () => { localStorage.setItem("kp-ios-hint", "off"); box.hidden = true; };
})();

start().catch((e) => { $("#main").hidden = false; $("#view").innerHTML = `<div class="card">Не вдалося завантажити журнал: ${esc(e.message)}</div>`; });
