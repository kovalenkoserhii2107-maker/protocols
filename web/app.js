// Інтерфейс журналу протоколів: перегляд, пошук, зведення; підключення Google Диска.
// Змінює дані лише MCP-сервер (через чат з Claude). Інтерфейс змінює тільки список доступу (для власника).
import { firebaseConfig, FIREBASE_SDK, backend } from "./config.js";
import { demoData } from "./demo-data.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ua = (iso) => (iso ? iso.slice(0, 10).split("-").reverse().join(".") : "");
const label = (p) => `№ ${p.number}${p.suffix || ""} від ${ua(p.date)}`;
const ORIGIN = { imported: "з Drive", created: "новий", from_extract: "з витягу" };
const ROLE = { head: "голова", secretary: "секретар", member: "член кафедри", speaker: "доповідач", guest: "запрошений" };

const state = { data: null, me: null, role: null, tab: "journal", filters: {}, fb: null };

// ---------------- Дані ----------------
async function loadFirebase() {
  const [{ initializeApp }, auth, fs] = await Promise.all([
    import(`${FIREBASE_SDK}/firebase-app.js`),
    import(`${FIREBASE_SDK}/firebase-auth.js`),
    import(`${FIREBASE_SDK}/firebase-firestore.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  return { auth, fs, authInst: auth.getAuth(app), db: fs.getFirestore(app) };
}

async function fetchAll() {
  const { fs, db } = state.fb;
  const names = ["protocols", "memos", "extracts", "documents", "tasks", "people", "audit"];
  const snaps = await Promise.all(names.map((n) => fs.getDocs(fs.collection(db, n))));
  const data = Object.fromEntries(names.map((n, i) => [n, snaps[i].docs.map((d) => ({ ...d.data(), id: d.id }))]));
  data.users = state.role === "owner" ? (await fs.getDocs(fs.collection(db, "users"))).docs.map((d) => ({ ...d.data(), id: d.id })) : [];
  const st = await fs.getDoc(fs.doc(db, "settings", "main"));
  data.settings = st.exists() ? st.data() : {};
  const drive = await fs.getDoc(fs.doc(db, "settings", "drive"));
  data.drive = drive.exists() ? drive.data() : null; // лише стан підключення, без токенів
  return data;
}

function normalize(data) {
  data.protocols = data.protocols.filter((p) => !p.deleted).sort((a, b) => b.date.localeCompare(a.date) || b.number - a.number);
  data.audit = (data.audit || []).sort((a, b) => b.at.localeCompare(a.at));
  return data;
}

// ---------------- Вхід ----------------
async function start() {
  if (!firebaseConfig.apiKey) {
    state.me = { email: "demo@example.com", displayName: "Демо" };
    state.role = "owner";
    state.data = normalize(demoData());
    $("#who").innerHTML = `<span class="chip warn">демо-дані</span>`;
    return showMain();
  }
  state.fb = await loadFirebase();
  const { auth, fs, authInst, db } = state.fb;
  $("#btn-login").onclick = () => auth.signInWithPopup(authInst, new auth.GoogleAuthProvider()).catch((e) => ($("#login-msg").textContent = e.message));
  auth.onAuthStateChanged(authInst, async (user) => {
    if (!user) { $("#main").hidden = true; $("#login").hidden = false; $("#who").textContent = ""; return; }
    state.me = user;
    $("#who").innerHTML = `<span>${esc(user.email)}</span><button id="btn-out">Вийти</button>`;
    $("#btn-out").onclick = () => auth.signOut(authInst);
    const u = await fs.getDoc(fs.doc(db, "users", user.email.toLowerCase())).catch(() => null);
    if (!u?.exists()) {
      $("#login").hidden = false; $("#main").hidden = true;
      $("#login-msg").textContent = `Акаунт ${user.email} не має доступу. Попросіть власника журналу додати його.`;
      return;
    }
    state.role = u.data().role;
    state.data = normalize(await fetchAll());
    showMain();
  });
  $("#login").hidden = false;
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
  for (const k of ["year", "number", "q"]) if (fromHash.get(k)) state.filters[k] = fromHash.get(k);
  render();
}

// ---------------- Вкладки ----------------
const views = {
  journal() {
    const d = state.data, f = state.filters;
    const years = [...new Set(d.protocols.map((p) => p.year))].sort().reverse();
    let list = d.protocols;
    if (f.year) list = list.filter((p) => p.year === f.year);
    if (f.number) list = list.filter((p) => `${p.number}${p.suffix || ""}` === f.number.trim());
    if (f.from) list = list.filter((p) => p.date >= f.from);
    if (f.to) list = list.filter((p) => p.date <= f.to);
    if (f.state === "draft") list = list.filter((p) => p.dirty);
    if (f.state === "extract") list = list.filter((p) => p.origin === "from_extract");
    if (f.q) {
      const q = f.q.toLowerCase();
      list = list.filter((p) => p.items.some((it) => [it.title, it.heard, it.decided].join(" ").toLowerCase().includes(q)));
    }
    return `
      <div class="card filters" id="filters">
        <label>Навчальний рік<select name="year"><option value="">усі</option>${years.map((y) => `<option ${f.year === y ? "selected" : ""}>${esc(y)}</option>`).join("")}</select></label>
        <label>Номер<input name="number" inputmode="numeric" placeholder="напр. 5" value="${esc(f.number || "")}"></label>
        <label>Від<input type="date" name="from" value="${esc(f.from || "")}"></label>
        <label>До<input type="date" name="to" value="${esc(f.to || "")}"></label>
        <label>Стан<select name="state"><option value="">усі</option><option value="draft" ${f.state === "draft" ? "selected" : ""}>є незаписані правки</option><option value="extract" ${f.state === "extract" ? "selected" : ""}>створені з витягу</option></select></label>
        <label class="wide">Пошук у питаннях<input name="q" type="search" placeholder="напр. навантаження" value="${esc(f.q || "")}"></label>
      </div>
      <p class="muted">Знайдено: ${list.length}</p>
      <div class="list">${list.map((p) => `
        <button class="row" data-open="${esc(p.id)}">
          <div><div class="t">Протокол ${esc(label(p))}</div>
          <div class="s">${esc(p.year)} · питань: ${p.items.length}${p.items[0] ? ` · ${esc(p.items[0].title)}${p.items.length > 1 ? "…" : ""}` : ""}</div></div>
          <div class="chips">${p.dirty ? `<span class="chip warn">правки не записані</span>` : ""}<span class="chip">${esc(ORIGIN[p.origin] || p.origin)}</span>${p.driveUrl ? `<span class="chip ok">у Drive</span>` : ""}</div>
        </button>`).join("") || `<div class="empty">Нічого не знайдено</div>`}</div>`;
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
      <div class="card"><h3>Протоколи за навчальними роками</h3>
        <table>${[...byYear.entries()].sort().reverse().map(([y, ps]) => {
          const nums = ps.map((p) => p.number); const max = Math.max(...nums);
          const gaps = []; for (let n = 1; n < max; n++) if (!nums.includes(n)) gaps.push(n);
          return `<tr><td>${esc(y)}</td><td style="width:45%"><div class="bar"><i style="width:${(ps.length / maxN) * 100}%"></i></div></td><td>${ps.length}</td><td class="muted">${gaps.length ? `пропущено № ${gaps.join(", ")}` : "без пропусків"}</td></tr>`;
        }).join("")}</table>
      </div>`;
  },

  memos() {
    const d = state.data;
    if (!d.memos.length) return `<div class="empty">Доповідних ще немає. Їх реєструє Claude, коли Татьяна надсилає доповідну в чат.</div>`;
    const byId = new Map(d.protocols.map((p) => [p.id, p]));
    return d.memos.map((m) => `<div class="card"><h3>${esc(m.title)}${m.date ? ` від ${ua(m.date)}` : ""}</h3><table>
      ${m.items.map((mi) => `<tr><td>${esc(mi.text)}<div class="muted">${[mi.year, mi.expectedProtocolNumber ? `очікується в № ${mi.expectedProtocolNumber}` : ""].filter(Boolean).map(esc).join(", ")}</div></td>
      <td>${mi.status === "open" ? `<span class="chip bad">немає в протоколі</span>` : `<span class="chip ok">${mi.status === "added" ? "дописано" : "є"}</span><div class="s">${byId.get(mi.protocolId) ? esc(label(byId.get(mi.protocolId))) : ""}</div>`}</td></tr>`).join("")}
    </table></div>`).join("");
  },

  extracts() {
    const d = state.data;
    if (!d.extracts.length) return `<div class="empty">Витягів ще немає.</div>`;
    return `<div class="list">${d.extracts.sort((a, b) => b.date.localeCompare(a.date)).map((e) => `
      <div class="row"><div><div class="t">Витяг з протоколу № ${esc(e.protocolNumber)}${esc(e.suffix || "")} від ${ua(e.date)}</div><div class="s">${esc(e.item?.title)}</div></div>
      <div class="chips">${e.protocolId ? `<span class="chip ok">протокол є</span>` : `<span class="chip bad">протоколу немає</span>`}</div></div>`).join("")}</div>`;
  },

  docs() {
    const d = state.data;
    const KIND = { memo: "доповідна", extract: "витяг", incoming: "вхідний", protocol: "протокол" };
    return `${driveCard()}<div class="list">${d.documents.map((x) => `
      <div class="row"><div><div class="t">${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</div><div class="s">${esc(KIND[x.kind] || x.kind)}${x.date ? ` · ${ua(x.date)}` : ""}</div></div></div>`).join("") || `<div class="empty">Документів ще немає.</div>`}</div>`;
  },

  tasks() {
    const d = state.data;
    const list = [...d.tasks].sort((a, b) => (a.status === b.status ? (a.due || "9").localeCompare(b.due || "9") : a.status === "open" ? -1 : 1));
    return `<div class="list">${list.map((t) => `<div class="row"><div><div class="t">${esc(t.title)}</div><div class="s">${esc(t.details)}${t.result ? ` · ${esc(t.result)}` : ""}</div></div>
      <div class="chips">${t.due ? `<span class="chip">до ${ua(t.due)}</span>` : ""}<span class="chip ${t.status === "open" ? "warn" : "ok"}">${t.status === "open" ? "відкрите" : "виконане"}</span></div></div>`).join("") || `<div class="empty">Завдань немає. Татьяна ставить їх у чаті з Claude.</div>`}</div>`;
  },

  people() {
    const d = state.data;
    return `<div class="card"><table><tr><th>ПІБ</th><th>Посада</th><th>Ролі</th></tr>${d.people.filter((p) => p.active !== false).sort((a, b) => a.fullName.localeCompare(b.fullName, "uk")).map((p) => `
      <tr><td>${esc(p.fullName)}<div class="muted">${esc([p.degree, p.title].filter(Boolean).join(", "))}</div></td><td>${esc(p.position)}</td><td>${(p.roles || []).map((r) => `<span class="chip">${esc(ROLE[r] || r)}</span>`).join(" ")}</td></tr>`).join("")}</table>
      <p class="muted">Довідник веде Claude у чаті Татьяни; звідси беруться голова, секретар і присутні.</p></div>`;
  },

  history() {
    return `<div class="card"><table>${state.data.audit.slice(0, 200).map((a) => `<tr><td class="muted" style="white-space:nowrap">${esc(new Date(a.at).toLocaleString("uk-UA"))}</td><td>${esc(a.actor)}</td><td>${esc(a.summary)}</td></tr>`).join("") || `<tr><td class="empty">Змін ще немає.</td></tr>`}</table></div>`;
  },

  access() {
    if (state.role !== "owner") return "";
    const d = state.data;
    const RL = { owner: "власник", editor: "редактор", viewer: "перегляд" };
    return `<div class="card"><h3>Хто може входити</h3><table>${d.users.map((u) => `<tr><td>${esc(u.email)}</td><td>${esc(RL[u.role])}</td><td>${u.email !== state.me.email ? `<button data-remove="${esc(u.email)}">Забрати</button>` : ""}</td></tr>`).join("")}</table>
      <form class="inline" id="add-user"><input name="email" type="email" required placeholder="email Google-акаунта"><select name="role"><option value="viewer">перегляд</option><option value="editor">редактор</option><option value="owner">власник</option></select><button class="primary">Надати доступ</button></form></div>`;
  },
};

function driveCard() {
  const dr = state.data.drive;
  const ready = backend.url && backend.googleClientId;
  return `<div class="card"><h3>Google Диск</h3>
    ${dr?.connected ? `<p>Підключено: ${esc(dr.email)}. Обрано ${dr.selectedCount ?? 0} файлів і папок.</p>` : `<p>Диск ще не підключено. Підключіть Google-акаунт, у якому лежить папка з протоколами, і виберіть протоколи, доповідні та витяги.</p>`}
    ${state.role === "owner" ? `<button class="primary" id="btn-drive" ${ready ? "" : "disabled"}>${dr?.connected ? "Вибрати ще файли" : "Підключити Google Диск"}</button>${ready ? "" : `<p class="muted">Стане доступним після розгортання серверної частини.</p>`}` : ""}</div>`;
}

// ---------------- Підключення Диска ----------------
// Одна згода Татьяни працює і для інтерфейсу, і для MCP-сервера:
// інтерфейс отримує одноразовий код (offline access) і передає його серверу, сервер міняє його
// на refresh token і зберігає в приватному бекенді. У браузері й у репозиторії токенів немає.
// Область доступу — drive.file: сервер бачить лише вибрані в Picker файли й ті, що створив сам.
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const loadScript = (src) => new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = fail; document.head.append(s); });

async function connectDrive() {
  await loadScript("https://accounts.google.com/gsi/client");
  const idToken = await state.me.getIdToken();
  const code = await new Promise((resolve, reject) => {
    google.accounts.oauth2.initCodeClient({
      client_id: backend.googleClientId, scope: DRIVE_SCOPE, ux_mode: "popup",
      callback: (r) => (r.code ? resolve(r.code) : reject(new Error(r.error || "Скасовано"))),
    }).requestCode();
  });
  const res = await fetch(`${backend.url}/drive/connect`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` }, body: JSON.stringify({ code }) });
  if (!res.ok) throw new Error(await res.text());
  const { pickerToken } = await res.json(); // короткочасний access token лише для Picker
  await pickFiles(pickerToken, idToken);
}

async function pickFiles(accessToken, idToken) {
  await loadScript("https://apis.google.com/js/api.js");
  await new Promise((ok) => gapi.load("picker", ok));
  const view = new google.picker.DocsView().setIncludeFolders(true).setSelectFolderEnabled(true).setMode(google.picker.DocsViewMode.LIST);
  new google.picker.PickerBuilder()
    .addView(view).enableFeature(google.picker.Feature.MULTISELECT_ENABLED)
    .setOAuthToken(accessToken).setDeveloperKey(firebaseConfig.apiKey).setAppId(backend.googleProjectNumber)
    .setLocale("uk").setTitle("Виберіть протоколи, доповідні, витяги")
    .setCallback(async (d) => {
      if (d.action !== google.picker.Action.PICKED) return;
      await fetch(`${backend.url}/drive/selected`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` }, body: JSON.stringify({ files: d.docs.map((x) => ({ id: x.id, name: x.name, mimeType: x.mimeType })) }) });
      state.data = normalize(await fetchAll()); render();
    }).build().setVisible(true);
}

// ---------------- Перегляд протоколу ----------------
function openProtocol(id) {
  const p = state.data.protocols.find((x) => x.id === id);
  if (!p) return;
  const a = p.attendees || {};
  $("#protocol-body").innerHTML = `<div class="doc">
    <h3>ПРОТОКОЛ ${esc(label(p))}</h3><p class="muted" style="text-align:center">${esc(p.title)} · ${esc(p.year)}</p>
    ${p.dirty ? `<p class="chip warn">Є правки, ще не записані в Drive</p>` : ""}
    ${p.driveUrl ? `<p><a href="${esc(p.driveUrl)}" target="_blank" rel="noopener">Відкрити документ у Google Диску</a></p>` : ""}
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
  if (filters) filters.oninput = (e) => {
    state.filters[e.target.name] = e.target.value;
    const keep = { ...state.filters };
    $("#view").innerHTML = views.journal();
    const el = $(`#filters [name="${e.target.name}"]`); el?.focus(); if (el?.setSelectionRange && el.type !== "date" && el.type !== "number") el.setSelectionRange(el.value.length, el.value.length);
    state.filters = keep; bind();
  };
  bind();
}

function bind() {
  $("#view").querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => openProtocol(b.dataset.open)));
  const drive = $("#btn-drive");
  if (drive) drive.onclick = () => connectDrive().catch((e) => alert(`Не вдалося підключити Диск: ${e.message}`));
  const add = $("#add-user");
  if (add) add.onsubmit = async (e) => {
    e.preventDefault();
    const email = add.email.value.trim().toLowerCase(), role = add.role.value;
    if (state.fb) await state.fb.fs.setDoc(state.fb.fs.doc(state.fb.db, "users", email), { email, role, addedAt: new Date().toISOString(), addedBy: state.me.email });
    state.data.users = state.data.users.filter((u) => u.email !== email).concat({ email, role });
    render();
  };
  $("#view").querySelectorAll("[data-remove]").forEach((b) => (b.onclick = async () => {
    if (!confirm(`Забрати доступ у ${b.dataset.remove}?`)) return;
    if (state.fb) await state.fb.fs.deleteDoc(state.fb.fs.doc(state.fb.db, "users", b.dataset.remove));
    state.data.users = state.data.users.filter((u) => u.email !== b.dataset.remove);
    render();
  }));
}

function groupBy(list, key) {
  const m = new Map();
  for (const x of list) { const k = key(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return m;
}

start().catch((e) => { $("#view").innerHTML = `<div class="card">Помилка запуску: ${esc(e.message)}</div>`; });
