// Leitura dos dados no repositorio PRIVADO do GitHub, com token somente leitura.
// So caminhos conhecidos e validados sao lidos: nada vem direto da URL.

export class DataError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MONTH_FILE_RE = /^\d{4}-\d{2}\.jsonl$/;
const REPORT_NAME_RE = /^\d{4}-(\d{2}-\d{2}|W\d{2})$/;
const EVENT_TYPES = new Set([
  "baseline", "member_joined", "member_left", "role_changed", "name_changed", "trophies_changed", "club_changed",
]);
const CACHE_TTL_MS = 30 * 1000;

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

const memCache = new Map(); // por isolate; vida curta
export function clearDataCache() {
  memCache.clear();
}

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
  if (Number.isNaN(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

export class DataStore {
  constructor(env, fetchImpl = fetch, now = () => Date.now()) {
    this.owner = String(env.DATA_OWNER || "").trim();
    this.repo = String(env.DATA_REPO || "").trim() || "brawl-club-data";
    this.branch = String(env.DATA_BRANCH || "").trim();
    this.token = String(env.DATA_GITHUB_TOKEN || "").trim();
    this.doFetch = (...a) => fetchImpl(...a); // evita "Illegal invocation" no Workers
    this.now = now;
  }

  assertConfigured() {
    if (!this.owner || !this.token) {
      throw new DataError(500, "Dados não configurados (faltam DATA_OWNER e DATA_GITHUB_TOKEN).");
    }
  }

  async gh(path, accept) {
    this.assertConfigured();
    let url = `https://api.github.com/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${path}`;
    if (this.branch) url += `?ref=${encodeURIComponent(this.branch)}`;
    const res = await this.doFetch(url, {
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: accept,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "brawl-club-site",
      },
    });
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) {
      throw new DataError(502, "O token do GitHub é inválido, venceu ou não tem permissão de leitura.");
    }
    if (!res.ok) throw new DataError(502, `Falha ao ler os dados (GitHub ${res.status}).`);
    return res;
  }

  async cached(key, loader) {
    const hit = memCache.get(key);
    const t = this.now();
    if (hit && t - hit.at < CACHE_TTL_MS) return hit.value;
    const value = await loader();
    memCache.set(key, { at: t, value });
    if (memCache.size > 200) memCache.delete(memCache.keys().next().value);
    return value;
  }

  text(path) {
    return this.cached(`t:${this.owner}/${this.repo}/${path}`, async () => {
      const res = await this.gh(path, "application/vnd.github.raw+json");
      return res ? await res.text() : null;
    });
  }

  async json(path) {
    const t = await this.text(path);
    if (t == null) return null;
    try { return JSON.parse(t); } catch { throw new DataError(502, `Arquivo inválido: ${path}`); }
  }

  list(path) {
    return this.cached(`l:${this.owner}/${this.repo}/${path}`, async () => {
      const res = await this.gh(path, "application/vnd.github+json");
      if (!res) return [];
      const body = await res.json();
      return Array.isArray(body) ? body.map((f) => ({ name: f.name, type: f.type })) : [];
    });
  }

  async binary(path) {
    const res = await this.gh(path, "application/vnd.github.raw+json");
    return res ? await res.arrayBuffer() : null;
  }

  // ---- consultas ----

  async members() {
    const state = await this.json("state.json");
    if (!state) throw new DataError(404, "Ainda não há dados coletados.");
    const csv = await this.text("exports/membros.csv");

    const metrics = new Map();
    if (csv) {
      const rows = parseCsv(csv);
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
  }

  async events({ days, type, q, limit }) {
    days = clampInt(days, 1, 90, 7);
    limit = clampInt(limit, 1, 2000, 500);
    type = EVENT_TYPES.has(type) ? type : "";
    q = String(q || "").trim().slice(0, 50).toLowerCase();

    const cutoff = this.now() - days * 86400000;
    const cutoffMonth = new Date(cutoff).toISOString().slice(0, 7);
    const files = (await this.list("events"))
      .filter((f) => f.type === "file" && MONTH_FILE_RE.test(f.name))
      .map((f) => f.name)
      .filter((n) => n.slice(0, 7) >= cutoffMonth)
      .sort();

    const out = [];
    for (const name of files) {
      const text = await this.text(`events/${name}`);
      if (!text) continue;
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (!ev || typeof ev.ts !== "string" || Date.parse(ev.ts) < cutoff) continue;
        if (type && ev.type !== type) continue;
        if (q && ![ev.name, ev.tag, ev.new, ev.old].some((v) => typeof v === "string" && v.toLowerCase().includes(q))) continue;
        out.push(ev);
      }
    }
    out.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
    return { total: out.length, truncated: out.length > limit, events: out.slice(0, limit) };
  }

  async reports() {
    const names = async (kind) =>
      (await this.list(`reports/${kind}`))
        .filter((f) => f.type === "file" && f.name.endsWith(".md") && REPORT_NAME_RE.test(f.name.slice(0, -3)))
        .map((f) => f.name.slice(0, -3))
        .sort()
        .reverse()
        .slice(0, 400);
    return { daily: await names("daily"), weekly: await names("weekly") };
  }

  async report(kind, name) {
    if (!["daily", "weekly"].includes(kind) || !REPORT_NAME_RE.test(name)) throw new DataError(400, "Relatório inválido.");
    const t = await this.text(`reports/${kind}/${name}.md`);
    if (t == null) throw new DataError(404, "Relatório não encontrado.");
    return t;
  }
}

export const DOWNLOADS = {
  "membros.xlsx": {
    path: "exports/membros.xlsx",
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  "membros.csv": { path: "exports/membros.csv", type: "text/csv; charset=utf-8" },
};
