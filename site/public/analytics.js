// Calculos dos graficos a partir do pacote ja descriptografado (sem DOM, testavel em Node).
// Mesma regra de "reset de temporada" do reports.py: na mesma consulta, a maioria perde troféus.

const DAY = 86400000;

/** Chave AAAA-MM-DD no fuso informado. */
export function dayKey(ms, tz = "America/Sao_Paulo") {
  return new Date(ms).toLocaleDateString("en-CA", { timeZone: tz });
}

const tsMs = (ev) => Date.parse(ev.ts);

export function detectResets(events, nMembers, ratio = 0.5) {
  const neg = new Map();
  for (const ev of events) {
    if (ev.type === "trophies_changed" && ev.delta < 0) neg.set(ev.ts, (neg.get(ev.ts) || 0) + 1);
  }
  const limit = Math.max(5, Math.ceil(ratio * nMembers));
  const out = new Set();
  for (const [ts, n] of neg) if (n >= limit) out.add(ts);
  return out;
}

const sorted = (events) => [...events].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

/** Total de troféus do clube ao longo do tempo (reconstruido de tras para frente a partir do estado atual). */
export function clubSeries(state, events, since, now) {
  const members = Object.values((state && state.members) || {});
  let total = members.reduce((s, m) => s + (m.trophies || 0), 0);
  const evs = sorted(events).filter((e) => tsMs(e) <= now);
  const groups = [];
  for (const ev of evs) {
    const last = groups[groups.length - 1];
    if (last && last.ts === ev.ts) last.evs.push(ev);
    else groups.push({ ts: ev.ts, evs: [ev] });
  }
  const pts = [{ t: now, v: total }];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    pts.push({ t: Date.parse(g.ts), v: total }); // valor logo depois do grupo
    for (const ev of g.evs) {
      if (ev.type === "trophies_changed") total -= ev.delta || 0;
      else if (ev.type === "member_joined") total -= ev.trophies || 0;
      else if (ev.type === "member_left") total += ev.trophies || 0;
    }
  }
  const startValue = total; // antes do primeiro evento conhecido
  pts.reverse();
  const out = [];
  let before = startValue;
  for (const p of pts) {
    if (p.t < since) before = p.v;
    else out.push(p);
  }
  out.unshift({ t: since, v: before });
  return dedupe(out);
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last.t === p.t) last.v = p.v;
    else out.push({ ...p });
  }
  return out;
}

/** Troféus de um jogador ao longo do tempo. */
export function memberSeries(state, events, tag, since, now) {
  const cur = state && state.members && state.members[tag];
  const mine = sorted(events).filter((e) => e.tag === tag && e.type === "trophies_changed" && tsMs(e) <= now);
  if (!mine.length) return cur ? [{ t: since, v: cur.trophies }, { t: now, v: cur.trophies }] : [];
  let before = mine[0].old;
  const pts = [];
  for (const e of mine) {
    const t = tsMs(e);
    if (t < since) before = e.new;
    else pts.push({ t, v: e.new });
  }
  const last = pts.length ? pts[pts.length - 1].v : before;
  return dedupe([{ t: since, v: before }, ...pts, { t: now, v: cur ? cur.trophies : last }]);
}

/** Mapa tag -> serie, para as mini-linhas da tabela (uma passada nos eventos). */
export function memberSeriesMap(state, events, since, now) {
  const byTag = new Map();
  for (const e of sorted(events)) {
    if (e.type !== "trophies_changed" || tsMs(e) > now) continue;
    if (!byTag.has(e.tag)) byTag.set(e.tag, []);
    byTag.get(e.tag).push(e);
  }
  const out = new Map();
  for (const [tag, m] of Object.entries((state && state.members) || {})) {
    const mine = byTag.get(tag) || [];
    let before = mine.length ? mine[0].old : m.trophies;
    const pts = [];
    for (const e of mine) {
      const t = tsMs(e);
      if (t < since) before = e.new;
      else pts.push({ t, v: e.new });
    }
    out.set(tag, dedupe([{ t: since, v: before }, ...pts, { t: now, v: m.trophies }]));
  }
  return out;
}

/** Por dia (fuso do clube): saldo de troféus (sem reset), entradas e saídas. */
export function dailySeries(events, resets, days, now, tz = "America/Sao_Paulo") {
  const rows = new Map();
  for (let i = days - 1; i >= 0; i--) {
    const k = dayKey(now - i * DAY, tz);
    rows.set(k, { day: k, net: 0, joined: 0, left: 0 });
  }
  for (const ev of events) {
    const r = rows.get(dayKey(tsMs(ev), tz));
    if (!r) continue;
    if (ev.type === "trophies_changed" && !resets.has(ev.ts)) r.net += ev.delta || 0;
    else if (ev.type === "member_joined") r.joined++;
    else if (ev.type === "member_left") r.left++;
  }
  return [...rows.values()];
}

/** Maiores ganhos no período (reset ignorado), só quem ainda está no clube. */
export function topGainers(state, events, resets, since, now, limit = 10) {
  const members = (state && state.members) || {};
  const g = new Map();
  for (const ev of events) {
    if (ev.type !== "trophies_changed" || resets.has(ev.ts)) continue;
    const t = tsMs(ev);
    if (t < since || t > now || !members[ev.tag]) continue;
    g.set(ev.tag, (g.get(ev.tag) || 0) + (ev.delta || 0));
  }
  return [...g].map(([tag, delta]) => ({ tag, name: members[tag].name, delta }))
    .sort((a, b) => b.delta - a.delta).slice(0, limit);
}

/** Quantos membros em cada faixa de troféus. */
export function histogram(state, step = 1000) {
  const vals = Object.values((state && state.members) || {}).map((m) => m.trophies || 0);
  if (!vals.length) return [];
  const lo = Math.floor(Math.min(...vals) / step) * step;
  const hi = Math.floor(Math.max(...vals) / step) * step;
  const bins = [];
  for (let b = lo; b <= hi; b += step) bins.push({ from: b, to: b + step - 1, count: 0 });
  for (const v of vals) bins[Math.floor((v - lo) / step)].count++;
  return bins;
}
