// Consultas sobre o pacote de dados ja descriptografado (tudo roda no navegador).
import { fromB64 } from "./crypto.js";
import { listPlayers, playerDetail } from "./players.js";
import { summarizeHealth } from "./health.js";

const EVENT_TYPES = new Set([
  "baseline", "member_joined", "member_left", "role_changed", "name_changed", "trophies_changed", "club_changed",
]);

const CSV_MAP = {
  "Ganho 24h": ["gain24h", "num"],
  "Ganho 7d": ["gain7d", "num"],
  "Ganho 30d": ["gain30d", "num"],
  "Última mudança de troféus": ["lastChange", "str"],
  "Dias sem mudança": ["daysIdle", "num"],
  "Status": ["status", "str"],
  "Entrada registrada": ["joinedAt", "str"],
  "Mudanças de cargo": ["roleChanges", "num"],
};

export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c !== "\r") field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ""));
}

function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? dflt : Math.min(max, Math.max(min, n));
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);

export function createStore(bundle, now = () => Date.now()) {
  const state = bundle.state;
  const events = Array.isArray(bundle.events) ? bundle.events : [];
  const reports = bundle.reports || { daily: {}, weekly: {} };

  const history = bundle.history && Array.isArray(bundle.history.players) ? bundle.history : null;
  const exList = () => (Array.isArray(bundle.exMembers) ? bundle.exMembers.filter((x) => x && typeof x.tag === "string") : []);
  const metricsMap = () => new Map(((self.members() || {}).members || []).map((m) => [m.tag, m]));

  const self = {
    generatedAt: bundle.generatedAt || null,
    hasData: Boolean(state),

    /** Saude da coleta (ultimas rodadas do workflow) ou null se nao disponivel. */
    health() { return summarizeHealth(bundle.health, now()); },

    /** Historico importado das planilhas manuais (ou null). */
    history() { return history; },

    /** Todas as pessoas conhecidas (membros, ex-membros da coleta e das planilhas). */
    players() {
      return listPlayers({ state, exMembers: exList(), history, metrics: metricsMap(), events, now: now() });
    },

    /** Todos os nomes ja usados por uma pessoa (para a busca). */
    playerNames(tag) {
      const hp = history ? history.players.find((x) => x.tag === tag) : null;
      const ex = exList().find((x) => x.tag === tag);
      return [...new Set([...(hp ? hp.names : []), ...(ex ? ex.names || [] : [])])];
    },

    /** Ficha completa de uma pessoa, juntando coleta e planilhas. */
    player(tag) {
      return playerDetail({ tag, state, exMembers: exList(), history, metrics: metricsMap(), events, now: now() });
    },

    /** Estado atual e eventos brutos (90 dias), para os graficos. */
    raw() { return { state, events }; },

    members() {
      if (!state) return null;
      const metrics = new Map();
      if (bundle.membersCsv) {
        const rows = parseCsv(bundle.membersCsv);
        const head = rows.shift() || [];
        const tagIdx = head.indexOf("Tag");
        for (const r of rows) {
          const m = {};
          head.forEach((h, i) => {
            const spec = CSV_MAP[h];
            if (!spec) return;
            const v = r[i] ?? "";
            m[spec[0]] = spec[1] === "num" ? (v === "" || Number.isNaN(Number(v)) ? null : Number(v)) : v;
          });
          if (tagIdx >= 0) metrics.set(r[tagIdx], m);
        }
      }
      const members = Object.entries(state.members || {}).map(([tag, m]) => ({
        tag, name: m.name, role: m.role, trophies: m.trophies, ...(metrics.get(tag) || {}),
      }));
      members.sort((a, b) => (b.trophies || 0) - (a.trophies || 0));
      return { club: state.club || {}, clubTag: state.club_tag || "", metricsAvailable: metrics.size > 0, members };
    },

    events({ days, type, q, limit } = {}) {
      days = clampInt(days, 1, 90, 7);
      limit = clampInt(limit, 1, 2000, 500);
      type = EVENT_TYPES.has(type) ? type : "";
      q = String(q || "").trim().slice(0, 50).toLowerCase();
      const cutoff = now() - days * 86400000;

      const out = events.filter((ev) => {
        if (Date.parse(ev.ts) < cutoff) return false;
        if (type && ev.type !== type) return false;
        if (q && ![ev.name, ev.tag, ev.new, ev.old].some((v) => typeof v === "string" && v.toLowerCase().includes(q))) return false;
        return true;
      });
      out.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
      return { total: out.length, truncated: out.length > limit, events: out.slice(0, limit) };
    },

    exMembers() {
      const list = Array.isArray(bundle.exMembers) ? bundle.exMembers.filter((x) => x && typeof x.tag === "string") : [];
      return { available: Array.isArray(bundle.exMembers), items: list };
    },

    reports() {
      const names = (m) => Object.keys(m || {}).sort().reverse();
      return { daily: names(reports.daily), weekly: names(reports.weekly) };
    },

    report(kind, name) {
      if (kind !== "daily" && kind !== "weekly") return null;
      return has(reports[kind], name) ? reports[kind][name] : null;
    },

    download(name) {
      if (name === "membros.csv" && bundle.membersCsv) {
        return { type: "text/csv;charset=utf-8", bytes: new TextEncoder().encode(bundle.membersCsv) };
      }
      if (name === "ex-membros.csv" && bundle.exMembersCsv) {
        return { type: "text/csv;charset=utf-8", bytes: new TextEncoder().encode(bundle.exMembersCsv) };
      }
      if (name === "membros.xlsx" && bundle.xlsxB64) {
        return { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: fromB64(bundle.xlsxB64) };
      }
      return null;
    },
  };
  return self;
}
