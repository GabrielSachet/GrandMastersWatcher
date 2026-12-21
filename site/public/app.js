import { renderMarkdown } from "./md.js";
import { decryptJson, WrongPasswordError } from "./crypto.js";
import { createStore } from "./store.js";
import { lineChart, barChart, hbarChart, sparkline, fmtInt, fmtSignedInt } from "./charts.js";
import { clubSeries, memberSeries, memberSeriesMap, dailySeries, topGainers, histogram, detectResets } from "./analytics.js";

const ROLE_PT = { member: "Membro", senior: "Sênior", vicePresident: "Vice-presidente", president: "Presidente" };
const TYPE_PT = {
  baseline: "Início da coleta", member_joined: "Entrou", member_left: "Saiu", role_changed: "Mudou de cargo",
  name_changed: "Mudou de nome", trophies_changed: "Troféus", club_changed: "Clube alterado",
};
const TZ = "America/Sao_Paulo";
const STORAGE_KEY = "painel_clube_senha";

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

let lastRaw = ""; // texto do ultimo pacote baixado (cada publicacao muda o texto: sal e iv novos)

async function fetchRaw(cache = "no-store") {
  let res;
  try {
    res = await fetch("./data.enc.json", { cache });
  } catch {
    throw new Error("Não foi possível baixar os dados. Verifique a conexão.");
  }
  if (res.status === 404) throw new Error("Os dados ainda não foram publicados.");
  if (!res.ok) throw new Error(`Erro ao baixar os dados (${res.status}).`);
  return res.text();
}

async function openRaw(raw, pass) {
  let blob;
  try { blob = JSON.parse(raw); } catch { throw new Error("Arquivo de dados inválido."); }
  const st = createStore(await decryptJson(blob, pass));
  lastRaw = raw;
  return st;
}

async function loadStore(pass) {
  return openRaw(await fetchRaw(), pass);
}

function remember(pass) {
  try {
    if (pass) localStorage.setItem(STORAGE_KEY, pass);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* armazenamento indisponivel */ }
}

let checkedAt = null;
function setUpdated(when, online = true) {
  const t = checkedAt ? checkedAt.toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }) : "—";
  const box = $("updated");
  box.replaceChildren(h("span", { class: "live" + (online ? "" : " off") }),
    `Dados de ${when} · verificado às ${t}`);
  box.dataset.when = when;
}

function enterApp() {
  $("lock").hidden = true;
  $("app").hidden = false;
  const when = store.generatedAt ? fmtTs(store.generatedAt) : "—";
  setUpdated(when);
  for (const k of Object.keys(loaded)) delete loaded[k];
  selectTab(currentTab);
}

async function unlock(pass, keep) {
  store = await loadStore(pass);
  checkedAt = new Date();
  password = pass;
  remember(keep ? pass : "");
  enterApp();
}

function logout() {
  store = null;
  password = "";
  remember("");
  $("app").hidden = true;
  $("lock").hidden = false;
  $("pw").value = "";
  $("pw").focus();
}

// ---------- atualização automática (a cada 60 s) ----------

const POLL_MS = 60000;
let polling = false;

async function pollOnce() {
  if (!store || polling || document.hidden) return;
  polling = true;
  try {
    const raw = await fetchRaw("no-cache"); // revalida no servidor (304 quando nada mudou)
    checkedAt = new Date();
    if (raw === lastRaw) { setUpdated($("updated").dataset.when || "—"); return; }
    // nao interrompe quem esta digitando numa busca; tenta de novo no proximo minuto
    const a = document.activeElement;
    if (a && a.matches && a.matches("main input, main select")) return;
    const next = await openRaw(raw, password);
    const scroll = window.scrollY;
    store = next;
    enterApp();
    window.scrollTo(0, scroll);
    showError("");
  } catch (ex) {
    if (ex instanceof WrongPasswordError) { logout(); $("lock-error").textContent = "A senha mudou. Entre de novo."; $("lock-error").hidden = false; return; }
    setUpdated($("updated").dataset.when || "—", false);
  } finally {
    polling = false;
  }
}
setInterval(pollOnce, POLL_MS);
document.addEventListener("visibilitychange", () => { if (!document.hidden) pollOnce(); });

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
    checkedAt = new Date();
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
const tabs = { resumo: renderResumo, graficos: renderGraficos, membros: renderMembros, exmembros: renderExMembros, eventos: renderEventos, relatorios: renderRelatorios };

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

// ---------- Gráficos ----------

function renderGraficos(root) {
  const data = store.members();
  if (!data) { root.replaceChildren(noData()); return; }
  const { state: st, events: evs } = store.raw();
  const nowMs = Date.now();
  const DAY = 86400000;
  const resets = detectResets(evs, data.members.length);
  const period = h("select", { "aria-label": "Período" },
    [["7", "Últimos 7 dias"], ["30", "Últimos 30 dias"], ["90", "Últimos 90 dias"]]
      .map(([v, t]) => h("option", { value: v }, t)));
  const player = h("select", { "aria-label": "Jogador" },
    data.members.map((m) => h("option", { value: m.tag }, `${m.name} (${fmtNum(m.trophies)})`)));
  const grid = h("div", { class: "charts" });
  const note = h("p", { class: "muted" });

  function draw() {
    const days = Number(period.value);
    const since = nowMs - days * DAY;
    const resetMarks = [...resets].map((ts) => ({ t: Date.parse(ts), label: "Reset de temporada" })).filter((m) => m.t >= since);
    const daily = dailySeries(evs, resets, days, nowMs);
    const dayLabel = (d) => d.day.slice(8, 10) + "/" + d.day.slice(5, 7);
    const cats = (fn) => daily.map((d) => ({ label: dayLabel(d), tip: dayLabel(d), bars: fn(d) }));
    const tag = player.value;
    const who = data.members.find((m) => m.tag === tag);

    grid.replaceChildren(
      lineChart({
        title: "Troféus do clube", series: [{ name: "Troféus", cls: "s1", step: true, points: clubSeries(st, evs, since, nowMs) }],
        marks: resetMarks, note: resetMarks.length ? "A linha tracejada marca um reset de temporada (queda geral de troféus)." : "",
      }),
      barChart({
        title: "Saldo de troféus por dia", note: "Soma das variações de todos os membros. Resets de temporada são ignorados.",
        cats: cats((d) => [{ v: d.net, name: "Saldo", cls: d.net >= 0 ? "pos" : "neg" }]),
        valueFmt: fmtSignedInt,
      }),
      barChart({
        title: "Entradas e saídas por dia",
        legend: [{ name: "Entradas", cls: "s1" }, { name: "Saídas", cls: "s2" }],
        cats: cats((d) => [{ v: d.joined, name: "Entradas", cls: "s1" }, { v: d.left, name: "Saídas", cls: "s2" }]),
        integer: true,
      }),
      hbarChart({
        title: `Maiores ganhos (${days} dias)`, cls: "s1", valueFmt: fmtSignedInt,
        rows: topGainers(st, evs, resets, since, nowMs, 10).map((g) => ({ label: g.name || g.tag, v: g.delta })),
      }),
      hbarChart({
        title: "Membros por faixa de troféus", cls: "s1",
        rows: histogram(st, 1000).map((b) => ({ label: `${fmtInt(b.from)}–${fmtInt(b.to)}`, v: b.count })),
      }),
      h("div", {},
        h("div", { class: "toolbar" }, h("label", { class: "muted", for: "player-sel" }, "Jogador:"), player),
        lineChart({
          title: who ? `Troféus de ${who.name}` : "Troféus do jogador",
          series: [{ name: "Troféus", cls: "s1", points: memberSeries(st, evs, tag, since, nowMs) }],
        })),
    );
    note.textContent = `Calculado a partir dos eventos dos últimos 90 dias (${fmtNum(evs.length)} registros). O gráfico do clube é reconstruído a partir dos membros atuais.`;
  }
  player.id = "player-sel";
  period.addEventListener("change", draw);
  player.addEventListener("change", draw);
  draw();
  root.replaceChildren(h("div", { class: "toolbar" }, period), grid, note);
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
    { key: "spark", label: "Tendência 7d", get: (m) => m.gain7d, cell: (m) => h("td", {}, sparkline(sparks.get(m.tag))) },
    { key: "lastChange", label: "Última mudança" },
    { key: "daysIdle", label: "Dias parado", num: true, fmt: (n) => (n == null ? "" : Number(n).toFixed(1).replace(".", ",")) },
    { key: "status", label: "Status", badge: true },
    { key: "joinedAt", label: "Entrada registrada" },
  ];
  const { state: st, events: evs } = store.raw();
  const nowMs = Date.now();
  const sparks = memberSeriesMap(st, evs, nowMs - 7 * 86400000, nowMs);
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
        if (c.cell) return c.cell(m);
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
