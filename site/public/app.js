import { renderMarkdown } from "./md.js";
import { decryptJson, WrongPasswordError } from "./crypto.js";
import { createStore } from "./store.js";
import { askGemini, buildClubContext, buildSystemPrompt, ChatError, DEFAULT_MODEL, MAX_QUESTION, MODEL_SUGGESTIONS, validModel } from "./chat.js";

const ROLE_PT = { member: "Membro", senior: "Sênior", vicePresident: "Vice-presidente", president: "Presidente" };
const TYPE_PT = {
  baseline: "Início da coleta", member_joined: "Entrou", member_left: "Saiu", role_changed: "Mudou de cargo",
  name_changed: "Mudou de nome", trophies_changed: "Troféus", club_changed: "Clube alterado",
};
const TZ = "America/Sao_Paulo";
const STORAGE_KEY = "painel_clube_senha";
const KEY_STORAGE = "painel_clube_gemini_key";
const MODEL_STORAGE = "painel_clube_gemini_model";

// ---------- utilidades ----------

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

const $ = (id) => document.getElementById(id);
const rolePt = (r) => ROLE_PT[r] || r || "";
const fmtNum = (n) => (n == null ? "" : Number(n).toLocaleString("pt-BR"));
const fmtSigned = (n) => (n == null ? "" : (n > 0 ? "+" : "") + Number(n).toLocaleString("pt-BR"));
const fmtTs = (ts) => new Date(ts).toLocaleString("pt-BR", { timeZone: TZ, dateStyle: "short", timeStyle: "short" });

function showError(msg) {
  const box = $("error");
  box.textContent = msg || "";
  box.hidden = !msg;
}

const signedCell = (n) => h("td", { class: "num " + (n > 0 ? "pos" : n < 0 ? "neg" : "") }, fmtSigned(n));

function statusBadge(s) {
  const cls = !s ? "" : s.startsWith("Ativo") ? "ok" : s.startsWith("Inativo") ? "bad" : "";
  return h("span", { class: "badge " + cls }, s || "—");
}

function eventDetail(ev) {
  switch (ev.type) {
    case "baseline": return `${ev.members} membros no início`;
    case "member_joined":
    case "member_left": return `${rolePt(ev.role)}, ${fmtNum(ev.trophies)} troféus`;
    case "role_changed": return `${rolePt(ev.old)} → ${rolePt(ev.new)}`;
    case "name_changed": return `${ev.old} → ${ev.new}`;
    case "trophies_changed": return `${fmtNum(ev.old)} → ${fmtNum(ev.new)} (${fmtSigned(ev.delta)})`;
    case "club_changed": return `${ev.field}: ${ev.old} → ${ev.new}`;
    default: return "";
  }
}
const eventPlayer = (ev) => (ev.type === "name_changed" ? ev.new : ev.name) || "";

function downloadButton(name, label, cls) {
  return h("button", {
    type: "button", class: "btn " + cls,
    onclick: () => {
      const f = store.download(name);
      if (!f) { showError("Arquivo ainda não gerado."); return; }
      const url = URL.createObjectURL(new Blob([f.bytes], { type: f.type }));
      const a = h("a", { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  }, label);
}

// ---------- senha e dados ----------

let store = null;
let password = "";

async function loadStore(pass) {
  let res;
  try {
    res = await fetch("./data.enc.json", { cache: "no-store" });
  } catch {
    throw new Error("Não foi possível baixar os dados. Verifique a conexão.");
  }
  if (res.status === 404) throw new Error("Os dados ainda não foram publicados.");
  if (!res.ok) throw new Error(`Erro ao baixar os dados (${res.status}).`);
  let blob;
  try { blob = await res.json(); } catch { throw new Error("Arquivo de dados inválido."); }
  return createStore(await decryptJson(blob, pass));
}

function remember(pass) {
  try {
    if (pass) localStorage.setItem(STORAGE_KEY, pass);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* armazenamento indisponivel */ }
}

function enterApp() {
  $("lock").hidden = true;
  $("app").hidden = false;
  const when = store.generatedAt ? fmtTs(store.generatedAt) : "—";
  $("updated").textContent = `Dados de ${when}`;
  for (const k of Object.keys(loaded)) delete loaded[k];
  selectTab(currentTab);
}

async function unlock(pass, keep) {
  store = await loadStore(pass);
  password = pass;
  remember(keep ? pass : "");
  enterApp();
}

function logout() {
  store = null;
  password = "";
  remember("");
  chatHistory.length = 0;
  sessionKey = "";
  lsSet(KEY_STORAGE, "");
  $("app").hidden = true;
  $("lock").hidden = false;
  $("pw").value = "";
  $("pw").focus();
}

$("lock-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("lock-btn"), err = $("lock-error");
  btn.disabled = true;
  btn.textContent = "Abrindo…";
  err.hidden = true;
  try {
    await unlock($("pw").value, $("remember").checked);
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
    $("pw").select();
  } finally {
    btn.disabled = false;
    btn.textContent = "Entrar";
  }
});

$("logout").addEventListener("click", logout);
$("refresh").addEventListener("click", async () => {
  const btn = $("refresh");
  btn.disabled = true;
  try {
    store = await loadStore(password);
    enterApp();
    showError("");
  } catch (ex) {
    showError(ex instanceof WrongPasswordError ? "A senha mudou. Saia e entre de novo." : ex.message);
  } finally {
    btn.disabled = false;
  }
});

// ---------- abas ----------

const loaded = {};
let currentTab = "resumo";
const tabs = { resumo: renderResumo, membros: renderMembros, exmembros: renderExMembros, eventos: renderEventos, relatorios: renderRelatorios, chat: renderChat };

function selectTab(name) {
  currentTab = name;
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  for (const t of Object.keys(tabs)) $(`tab-${t}`).hidden = t !== name;
  showError("");
  if (!loaded[name]) {
    loaded[name] = true;
    try { tabs[name]($(`tab-${name}`)); } catch (e) { loaded[name] = false; showError(e.message); }
  }
}

const noData = () => h("p", { class: "empty" }, "Ainda não há dados coletados.");

// ---------- Resumo ----------

function renderResumo(root) {
  const data = store.members();
  if (!data) { root.replaceChildren(noData()); return; }
  const reports = store.reports();
  const inativos = data.members.filter((m) => (m.status || "").startsWith("Inativo")).length;
  const gain24 = data.members.reduce((s, m) => s + (m.gain24h || 0), 0);

  $("club-name").textContent = data.club.name || "Painel do clube";
  $("club-sub").textContent = [data.clubTag, data.club.type].filter(Boolean).join(" · ");

  const card = (label, value) => h("div", { class: "card" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value));
  const parts = [h("div", { class: "cards" },
    card("Membros", fmtNum(data.members.length)),
    card("Troféus do clube", fmtNum(data.club.trophies)),
    data.metricsAvailable ? card("Inativos", fmtNum(inativos)) : null,
    data.metricsAvailable ? card("Variação 24h", fmtSigned(gain24)) : null,
  )];
  if (!data.metricsAvailable) parts.push(h("p", { class: "muted" }, "As métricas (ganhos, inatividade) aparecem depois do primeiro relatório diário."));

  const last = reports.daily[0];
  if (last) {
    const body = h("div", { class: "report-body" });
    body.innerHTML = renderMarkdown(store.report("daily", last)); // renderMarkdown escapa todo o conteudo
    parts.push(h("h2", {}, "Último relatório diário"), body);
  }
  root.replaceChildren(...parts);
}

// ---------- Membros ----------

function renderMembros(root) {
  const data = store.members();
  if (!data) { root.replaceChildren(noData()); return; }

  const cols = [
    { key: "rank", label: "#", num: true },
    { key: "name", label: "Nome" },
    { key: "tag", label: "Tag" },
    { key: "role", label: "Cargo", get: (m) => rolePt(m.role) },
    { key: "trophies", label: "Troféus", num: true, fmt: fmtNum },
    { key: "gain24h", label: "24h", num: true, signed: true },
    { key: "gain7d", label: "7d", num: true, signed: true },
    { key: "gain30d", label: "30d", num: true, signed: true },
    { key: "lastChange", label: "Última mudança" },
    { key: "daysIdle", label: "Dias parado", num: true, fmt: (n) => (n == null ? "" : Number(n).toFixed(1).replace(".", ",")) },
    { key: "status", label: "Status", badge: true },
    { key: "joinedAt", label: "Entrada registrada" },
  ];
  let sortKey = "trophies", sortDir = -1, query = "";
  const search = h("input", { type: "search", placeholder: "Buscar nome ou tag", "aria-label": "Buscar membro" });
  const tbody = h("tbody");
  const thead = h("tr");
  const value = (m, c) => (c.get ? c.get(m) : m[c.key]);

  function draw() {
    const q = query.toLowerCase();
    let rows = data.members.map((m, i) => ({ ...m, rank: i + 1 })); // posicao por troféus
    if (q) rows = rows.filter((m) => `${m.name} ${m.tag}`.toLowerCase().includes(q));
    const col = cols.find((c) => c.key === sortKey);
    rows.sort((a, b) => {
      const va = value(a, col), vb = value(b, col);
      if (va == null || va === "") return 1;
      if (vb == null || vb === "") return -1;
      return (typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "pt-BR")) * sortDir;
    });
    tbody.replaceChildren(...rows.map((m) =>
      h("tr", {}, cols.map((c) => {
        const v = value(m, c);
        if (c.signed) return signedCell(v);
        if (c.badge) return h("td", {}, statusBadge(v));
        return h("td", { class: c.num ? "num" : "" }, c.fmt ? c.fmt(v) : (v ?? ""));
      })),
    ));
    thead.replaceChildren(...cols.map((c) =>
      h("th", {
        class: "sortable" + (c.num ? " num" : ""),
        "aria-sort": sortKey === c.key ? (sortDir > 0 ? "ascending" : "descending") : "none",
        onclick: () => { sortDir = sortKey === c.key ? -sortDir : (c.num ? -1 : 1); sortKey = c.key; draw(); },
      }, c.label + (sortKey === c.key ? (sortDir > 0 ? " ▲" : " ▼") : "")),
    ));
  }
  search.addEventListener("input", () => { query = search.value.trim(); draw(); });
  draw();

  root.replaceChildren(
    h("div", { class: "toolbar" },
      search, h("span", { class: "spacer" }),
      downloadButton("membros.xlsx", "Baixar XLSX", ""),
      downloadButton("membros.csv", "Baixar CSV", "secondary"),
    ),
    h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, thead), tbody)),
    h("p", { class: "muted" }, "Troféus e cargos vêm da última coleta. Ganhos, inatividade e status são recalculados uma vez por dia. Atividade = mudança de troféus."),
  );
}

// ---------- Ex-membros ----------

function renderExMembros(root) {
  const { items } = store.exMembers();
  if (!items.length) {
    root.replaceChildren(h("p", { class: "empty" }, "Nenhum ex-membro registrado ainda. Quem sair do clube depois do início da coleta aparece aqui."));
    return;
  }
  const dash = (v) => (v == null || v === "" ? "" : v);
  const cols = [
    { key: "name", label: "Nome" },
    { key: "tag", label: "Tag" },
    { key: "last_role", label: "Último cargo", get: (x) => rolePt(x.last_role) },
    { key: "left_at", label: "Saiu em", fmt: (v) => (v ? fmtTs(v) : "") },
    { key: "days_in_club", label: "Dias no clube", num: true,
      get: (x) => x.days_in_club,
      fmt: (v, x) => (v == null ? "" : (x.was_member_before_collection ? "≥ " : "") + Number(v).toFixed(1).replace(".", ",")) },
    { key: "times_joined", label: "Passagens", num: true, fmt: fmtNum },
    { key: "trophies_at_exit", label: "Troféus ao sair", num: true, fmt: fmtNum },
    { key: "peak_in_club", label: "Pico no clube", num: true, fmt: fmtNum },
    { key: "gain_in_club", label: "Ganho no clube", num: true, signed: true },
    { key: "last_activity", label: "Última atividade", fmt: (v) => (v ? fmtTs(v) : "") },
    { key: "record", label: "Recorde (perfil)", num: true, get: (x) => x.profile?.highestTrophies ?? null, fmt: fmtNum },
    { key: "level", label: "Nível", num: true, get: (x) => x.profile?.expLevel ?? null, fmt: fmtNum },
    { key: "club", label: "Clube atual", get: (x) => (x.profile ? (x.profile.club ? x.profile.club.name || x.profile.club.tag : "Sem clube") : "") },
  ];
  let sortKey = "left_at", sortDir = -1, query = "";
  const search = h("input", { type: "search", placeholder: "Buscar nome ou tag", "aria-label": "Buscar ex-membro" });
  const tbody = h("tbody");
  const thead = h("tr");
  const value = (x, c) => (c.get ? c.get(x) : x[c.key]);

  function draw() {
    const q = query.toLowerCase();
    let rows = items;
    if (q) rows = rows.filter((x) => `${x.name} ${x.tag} ${(x.names || []).join(" ")}`.toLowerCase().includes(q));
    const col = cols.find((c) => c.key === sortKey);
    rows = [...rows].sort((a, b) => {
      const va = value(a, col), vb = value(b, col);
      if (va == null || va === "") return 1;
      if (vb == null || vb === "") return -1;
      return (typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), "pt-BR")) * sortDir;
    });
    tbody.replaceChildren(...rows.map((x) =>
      h("tr", {}, cols.map((c) => {
        const v = value(x, c);
        if (c.signed) return signedCell(v);
        return h("td", { class: c.num ? "num" : "" }, c.fmt ? c.fmt(v, x) : dash(v));
      })),
    ));
    thead.replaceChildren(...cols.map((c) =>
      h("th", {
        class: "sortable" + (c.num ? " num" : ""),
        "aria-sort": sortKey === c.key ? (sortDir > 0 ? "ascending" : "descending") : "none",
        onclick: () => { sortDir = sortKey === c.key ? -sortDir : (c.num ? -1 : 1); sortKey = c.key; draw(); },
      }, c.label + (sortKey === c.key ? (sortDir > 0 ? " ▲" : " ▼") : "")),
    ));
  }
  search.addEventListener("input", () => { query = search.value.trim(); draw(); });
  draw();

  root.replaceChildren(
    h("div", { class: "toolbar" },
      search, h("span", { class: "spacer" }),
      downloadButton("ex-membros.csv", "Baixar CSV", "secondary"),
    ),
    h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, thead), tbody)),
    h("p", { class: "muted" }, "Só aparecem pessoas que saíram depois do início da coleta. “≥” indica que já estavam no clube antes e o tempo real é maior. Dados de perfil (recorde, nível, clube atual) vêm da última foto salva da conta; o CSV tem mais colunas."),
  );
}

// ---------- Eventos ----------

function renderEventos(root) {
  const days = h("select", { "aria-label": "Período" },
    [["1", "Último dia"], ["7", "Últimos 7 dias"], ["30", "Últimos 30 dias"], ["90", "Últimos 90 dias"]]
      .map(([v, t]) => h("option", { value: v, selected: v === "7" }, t)));
  const type = h("select", { "aria-label": "Tipo de evento" },
    h("option", { value: "" }, "Todos os tipos"),
    Object.entries(TYPE_PT).map(([v, t]) => h("option", { value: v }, t)));
  const q = h("input", { type: "search", placeholder: "Nome ou tag", "aria-label": "Buscar jogador" });
  const info = h("p", { class: "muted" });
  const tbody = h("tbody");

  function load() {
    const r = store.events({ days: days.value, type: type.value, q: q.value, limit: 500 });
    tbody.replaceChildren(...r.events.map((ev) =>
      h("tr", {}, h("td", {}, fmtTs(ev.ts)), h("td", {}, TYPE_PT[ev.type] || ev.type),
        h("td", {}, eventPlayer(ev)), h("td", {}, ev.tag || ""), h("td", {}, eventDetail(ev)))));
    info.textContent = `${fmtNum(r.total)} evento(s)` + (r.truncated ? `; mostrando os ${fmtNum(r.events.length)} mais recentes. Refine os filtros.` : ".");
  }
  [days, type].forEach((el) => el.addEventListener("change", load));
  q.addEventListener("input", load);

  root.replaceChildren(
    h("div", { class: "toolbar" }, days, type, q),
    info,
    h("div", { class: "table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Quando", "Tipo", "Jogador", "Tag", "Detalhe"].map((t) => h("th", {}, t)))), tbody)),
  );
  load();
}

// ---------- Relatórios ----------

function renderRelatorios(root) {
  const list = store.reports();
  if (!list.daily.length && !list.weekly.length) {
    root.replaceChildren(h("p", { class: "empty" }, "Ainda não há relatórios. O primeiro é gerado no próximo horário diário."));
    return;
  }
  const body = h("div", { class: "report-body" }, h("p", { class: "empty" }, "Escolha um relatório."));
  const buttons = [];

  function open(kind, name, btn) {
    buttons.forEach((b) => b.removeAttribute("aria-current"));
    btn.setAttribute("aria-current", "true");
    const md = store.report(kind, name);
    body.innerHTML = md == null ? "" : renderMarkdown(md); // renderMarkdown escapa todo o conteudo
  }
  const group = (title, kind, names) => [
    h("h3", {}, title),
    ...names.map((n) => {
      const b = h("button", { type: "button", onclick: () => open(kind, n, b) }, n);
      buttons.push(b);
      return b;
    }),
    names.length ? null : h("p", { class: "muted" }, "Nenhum ainda."),
  ];
  root.replaceChildren(h("div", { class: "reports" },
    h("div", { class: "report-list" }, group("Semanais", "weekly", list.weekly), group("Diários", "daily", list.daily)),
    body));
  if (buttons[0]) buttons[0].click();
}

// ---------- Chat com IA ----------

const chatHistory = []; // [{ role: "user" | "model", text }], fica so na memoria da aba
let sessionKey = ""; // chave digitada, mantida ate sair (mesmo sem "lembrar")

function lsGet(k) { try { return localStorage.getItem(k) || ""; } catch { return ""; } }
function lsSet(k, v) {
  try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* armazenamento indisponivel */ }
}

const CHAT_EXAMPLES = [
  "Quem está inativo há mais tempo?",
  "Quem mais ganhou troféus nos últimos 7 dias?",
  "Quem entrou ou saiu do clube esta semana?",
  "Resuma o último relatório diário.",
];

function renderChat(root) {
  const keyInput = h("input", { type: "password", autocomplete: "off", spellcheck: "false", placeholder: "Cole aqui a chave do Google AI Studio", "aria-label": "Chave da API do Gemini", value: lsGet(KEY_STORAGE) || sessionKey });
  const modelInput = h("input", { type: "text", list: "model-list", spellcheck: "false", "aria-label": "Modelo", value: lsGet(MODEL_STORAGE) || DEFAULT_MODEL });
  const datalist = h("datalist", { id: "model-list" }, MODEL_SUGGESTIONS.map((m) => h("option", { value: m })));
  const remember = h("input", { type: "checkbox", id: "chat-remember", checked: Boolean(lsGet(KEY_STORAGE)) });
  const status = h("p", { class: "muted", role: "status" });
  const log = h("div", { class: "chat-log", "aria-live": "polite" });
  const box = h("textarea", { rows: "2", maxlength: String(MAX_QUESTION), placeholder: "Pergunte algo sobre o clube…", "aria-label": "Pergunta" });
  const send = h("button", { class: "btn", type: "submit" }, "Enviar");
  const clear = h("button", { class: "btn secondary", type: "button" }, "Limpar conversa");
  let busy = false;

  const bubble = (m) => {
    const el = h("div", { class: "msg " + (m.role === "user" ? "user" : "bot") });
    if (m.role === "user") el.textContent = m.text;
    else el.innerHTML = renderMarkdown(m.text); // renderMarkdown escapa todo o conteudo
    return el;
  };
  function draw() {
    if (!chatHistory.length) {
      log.replaceChildren(h("div", { class: "chat-empty" },
        h("p", { class: "muted" }, "Exemplos:"),
        CHAT_EXAMPLES.map((q) => h("button", { type: "button", class: "chip", onclick: () => { box.value = q; box.focus(); } }, q))));
      return;
    }
    log.replaceChildren(...chatHistory.map(bubble));
    log.scrollTop = log.scrollHeight;
  }

  function saveSettings() {
    sessionKey = keyInput.value.trim();
    lsSet(KEY_STORAGE, remember.checked ? keyInput.value.trim() : "");
    lsSet(MODEL_STORAGE, modelInput.value.trim() === DEFAULT_MODEL ? "" : modelInput.value.trim());
  }
  [keyInput, modelInput, remember].forEach((el) => el.addEventListener("change", saveSettings));

  clear.addEventListener("click", () => { chatHistory.length = 0; status.textContent = ""; draw(); });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
  });

  const form = h("form", { class: "chat-form" }, box, h("div", { class: "toolbar" }, send, clear));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = box.value.trim();
    if (!q || busy) return;
    const key = keyInput.value.trim();
    const model = modelInput.value.trim() || DEFAULT_MODEL;
    if (!key) { status.textContent = "Cole sua chave do Google AI Studio acima para começar."; keyInput.focus(); return; }
    if (!validModel(model)) { status.textContent = "Nome de modelo inválido."; modelInput.focus(); return; }
    saveSettings();
    busy = true; send.disabled = true;
    status.textContent = "Pensando…";
    chatHistory.push({ role: "user", text: q });
    box.value = "";
    draw();
    try {
      const system = buildSystemPrompt(buildClubContext(store));
      const answer = await askGemini({ apiKey: key, model, system, history: chatHistory });
      chatHistory.push({ role: "model", text: answer });
      status.textContent = "";
    } catch (ex) {
      chatHistory.pop(); // a pergunta nao foi respondida: devolve ao campo para tentar de novo
      box.value = q;
      status.textContent = ex instanceof ChatError ? ex.message : "Erro inesperado ao falar com a IA.";
    } finally {
      busy = false; send.disabled = false;
      draw();
    }
  });

  root.replaceChildren(
    h("div", { class: "notice" },
      h("strong", {}, "Antes de usar: "),
      "ao perguntar, nomes, tags e troféus dos membros são enviados ao Google. No plano gratuito do Google AI Studio, o Google pode usar esses dados para melhorar seus produtos (exceto no Reino Unido, Suíça e Espaço Econômico Europeu). Use só se todos no clube estiverem de acordo. A chave fica só neste navegador e nunca passa pelo painel."),
    h("details", { class: "settings", open: !keyInput.value },
      h("summary", {}, "Configurações da IA"),
      h("div", { class: "settings-grid" },
        h("label", {}, "Chave da API (grátis em aistudio.google.com/apikey)", keyInput),
        h("label", {}, "Modelo", modelInput, datalist),
        h("label", { class: "check", for: "chat-remember" }, remember, "Lembrar a chave neste aparelho (só use em aparelho seu; “Sair” apaga)"),
        h("p", { class: "muted" }, "O plano gratuito tem limites por minuto e por dia. Se aparecer erro de limite, espere um pouco."))),
    log, status, form);
  draw();
}

// ---------- início ----------

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));

(async function autoUnlock() {
  let saved = "";
  try { saved = localStorage.getItem(STORAGE_KEY) || ""; } catch { /* ignora */ }
  if (!saved) return;
  $("remember").checked = true;
  try {
    await unlock(saved, true);
  } catch (ex) {
    if (ex instanceof WrongPasswordError) remember(""); // senha mudou: esquece a antiga
  }
})();
