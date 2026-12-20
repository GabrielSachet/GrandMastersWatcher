import { renderMarkdown } from "/md.js";

const ROLE_PT = { member: "Membro", senior: "Sênior", vicePresident: "Vice-presidente", president: "Presidente" };
const TYPE_PT = {
  baseline: "Início da coleta", member_joined: "Entrou", member_left: "Saiu", role_changed: "Mudou de cargo",
  name_changed: "Mudou de nome", trophies_changed: "Troféus", club_changed: "Clube alterado",
};
const TZ = "America/Sao_Paulo";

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

const rolePt = (r) => ROLE_PT[r] || r || "";
const fmtNum = (n) => (n == null ? "" : Number(n).toLocaleString("pt-BR"));
const fmtSigned = (n) => (n == null ? "" : (n > 0 ? "+" : "") + Number(n).toLocaleString("pt-BR"));
const fmtTs = (ts) => new Date(ts).toLocaleString("pt-BR", { timeZone: TZ, dateStyle: "short", timeStyle: "short" });

function showError(msg) {
  const box = document.getElementById("error");
  box.textContent = msg || "";
  box.hidden = !msg;
}

async function api(path, { text = false } = {}) {
  let res;
  try {
    res = await fetch(path, { headers: { Accept: text ? "text/markdown" : "application/json" } });
  } catch {
    throw new Error("Não foi possível carregar. Se a sessão expirou, recarregue a página.");
  }
  if (res.status === 401 || res.status === 403) throw new Error("Sem permissão ou sessão expirada. Recarregue a página.");
  if (!res.ok) {
    let msg = `Erro ${res.status}`;
    try { msg = (await res.json()).error || msg; } catch { /* sem corpo JSON */ }
    throw new Error(msg);
  }
  return text ? res.text() : res.json();
}

function signedCell(n) {
  return h("td", { class: "num " + (n > 0 ? "pos" : n < 0 ? "neg" : "") }, fmtSigned(n));
}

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

// ---------- abas ----------

const loaded = {};
const tabs = {
  resumo: renderResumo,
  membros: renderMembros,
  eventos: renderEventos,
  relatorios: renderRelatorios,
};

function selectTab(name) {
  document.querySelectorAll(".tabs button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
  for (const t of Object.keys(tabs)) document.getElementById(`tab-${t}`).hidden = t !== name;
  showError("");
  if (!loaded[name]) {
    loaded[name] = true;
    tabs[name](document.getElementById(`tab-${name}`)).catch((e) => { loaded[name] = false; showError(e.message); });
  }
}

// ---------- Resumo ----------

let membersData = null;
async function getMembers() {
  if (!membersData) membersData = await api("/api/members");
  return membersData;
}

async function renderResumo(root) {
  root.replaceChildren(h("p", { class: "empty" }, "Carregando…"));
  const [data, reports] = await Promise.all([getMembers(), api("/api/reports")]);
  const inativos = data.members.filter((m) => (m.status || "").startsWith("Inativo")).length;
  const gain24 = data.members.reduce((s, m) => s + (m.gain24h || 0), 0);

  document.getElementById("club-name").textContent = data.club.name || "Painel do clube";
  document.getElementById("club-sub").textContent = [data.clubTag, data.club.type].filter(Boolean).join(" · ");

  const card = (label, value) => h("div", { class: "card" }, h("div", { class: "label" }, label), h("div", { class: "value" }, value));
  const cards = h("div", { class: "cards" },
    card("Membros", fmtNum(data.members.length)),
    card("Troféus do clube", fmtNum(data.club.trophies)),
    data.metricsAvailable ? card("Inativos", fmtNum(inativos)) : null,
    data.metricsAvailable ? card("Variação 24h", fmtSigned(gain24)) : null,
  );

  const parts = [cards];
  if (!data.metricsAvailable) {
    parts.push(h("p", { class: "muted" }, "As métricas (ganhos, inatividade) aparecem depois do primeiro relatório diário."));
  }
  const last = reports.daily[0];
  if (last) {
    const md = await api(`/api/report?kind=daily&name=${encodeURIComponent(last)}`, { text: true });
    const body = h("div", { class: "report-body" });
    body.innerHTML = renderMarkdown(md); // renderMarkdown escapa todo o conteudo
    parts.push(h("h2", {}, "Último relatório diário"), body);
  }
  root.replaceChildren(...parts);
}

// ---------- Membros ----------

async function renderMembros(root) {
  root.replaceChildren(h("p", { class: "empty" }, "Carregando…"));
  const data = await getMembers();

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
    rows.sort((a, b) => {
      const col = cols.find((c) => c.key === sortKey);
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
        return h("td", { class: c.num ? "num" : "" }, c.fmt ? c.fmt(v) : v ?? "");
      })),
    ));
    thead.replaceChildren(...cols.map((c) =>
      h("th", {
        class: "sortable" + (c.num ? " num" : ""), "aria-sort": sortKey === c.key ? (sortDir > 0 ? "ascending" : "descending") : "none",
        onclick: () => { sortDir = sortKey === c.key ? -sortDir : (c.num ? -1 : 1); sortKey = c.key; draw(); },
      }, c.label + (sortKey === c.key ? (sortDir > 0 ? " ▲" : " ▼") : "")),
    ));
  }
  search.addEventListener("input", () => { query = search.value.trim(); draw(); });
  draw();

  root.replaceChildren(
    h("div", { class: "toolbar" },
      search, h("span", { class: "spacer" }),
      h("a", { class: "btn", href: "/api/download/membros.xlsx" }, "Baixar XLSX"),
      h("a", { class: "btn secondary", href: "/api/download/membros.csv" }, "Baixar CSV"),
    ),
    h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, thead), tbody)),
    h("p", { class: "muted" }, "Troféus e cargos vêm da última coleta. Ganhos, inatividade e status são recalculados uma vez por dia. Atividade = mudança de troféus."),
  );
}

// ---------- Eventos ----------

async function renderEventos(root) {
  const days = h("select", { "aria-label": "Período" },
    [["1", "Último dia"], ["7", "Últimos 7 dias"], ["30", "Últimos 30 dias"], ["90", "Últimos 90 dias"]].map(([v, t]) => h("option", { value: v, selected: v === "7" }, t)));
  const type = h("select", { "aria-label": "Tipo de evento" },
    h("option", { value: "" }, "Todos os tipos"),
    Object.entries(TYPE_PT).map(([v, t]) => h("option", { value: v }, t)));
  const q = h("input", { type: "search", placeholder: "Nome ou tag", "aria-label": "Buscar jogador" });
  const info = h("p", { class: "muted" });
  const tbody = h("tbody");
  let timer = null;

  async function load() {
    info.textContent = "Carregando…";
    const params = new URLSearchParams({ days: days.value, type: type.value, q: q.value.trim(), limit: "500" });
    try {
      const r = await api(`/api/events?${params}`);
      tbody.replaceChildren(...r.events.map((ev) =>
        h("tr", {}, h("td", {}, fmtTs(ev.ts)), h("td", {}, TYPE_PT[ev.type] || ev.type), h("td", {}, eventPlayer(ev)), h("td", {}, ev.tag || ""), h("td", {}, eventDetail(ev)))));
      info.textContent = `${fmtNum(r.total)} evento(s)` + (r.truncated ? `; mostrando os ${fmtNum(r.events.length)} mais recentes. Refine os filtros.` : ".");
      showError("");
    } catch (e) { info.textContent = ""; showError(e.message); }
  }
  [days, type].forEach((el) => el.addEventListener("change", load));
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 300); });

  root.replaceChildren(
    h("div", { class: "toolbar" }, days, type, q),
    info,
    h("div", { class: "table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["Quando", "Tipo", "Jogador", "Tag", "Detalhe"].map((t) => h("th", {}, t)))), tbody)),
  );
  await load();
}

// ---------- Relatórios ----------

async function renderRelatorios(root) {
  const list = await api("/api/reports");
  if (!list.daily.length && !list.weekly.length) {
    root.replaceChildren(h("p", { class: "empty" }, "Ainda não há relatórios. O primeiro é gerado no próximo horário diário."));
    return;
  }
  const body = h("div", { class: "report-body" }, h("p", { class: "empty" }, "Escolha um relatório."));
  const buttons = [];

  async function open(kind, name, btn) {
    buttons.forEach((b) => b.removeAttribute("aria-current"));
    btn.setAttribute("aria-current", "true");
    body.replaceChildren(h("p", { class: "empty" }, "Carregando…"));
    try {
      const md = await api(`/api/report?kind=${kind}&name=${encodeURIComponent(name)}`, { text: true });
      body.innerHTML = renderMarkdown(md); // renderMarkdown escapa todo o conteudo
      showError("");
    } catch (e) { body.replaceChildren(); showError(e.message); }
  }
  const group = (title, kind, names) => [
    h("h3", {}, title),
    ...(names.length ? names : []).map((n) => {
      const b = h("button", { type: "button", onclick: () => open(kind, n, b) }, n);
      buttons.push(b);
      return b;
    }),
    names.length ? null : h("p", { class: "muted" }, "Nenhum ainda."),
  ];
  root.replaceChildren(h("div", { class: "reports" },
    h("div", { class: "report-list" }, group("Semanais", "weekly", list.weekly), group("Diários", "daily", list.daily)),
    body));
  const first = buttons[0];
  if (first) first.click();
}

// ---------- início ----------

document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => selectTab(b.dataset.tab)));
api("/api/me").then((m) => { document.getElementById("who").textContent = m.email ? `Conectado como ${m.email}` : ""; }).catch(() => {});
selectTab("resumo");
