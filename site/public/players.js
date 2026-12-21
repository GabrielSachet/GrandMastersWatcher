// Junta tudo o que se sabe de cada pessoa: coleta pela API (exata, desde que ela começou)
// e histórico das planilhas manuais (aproximado, em milhares de troféus). Sem DOM; testável em Node.

const TZ = "America/Sao_Paulo";
const DAY = 86400000;

export const STATUS_PT = {
  member: "Membro", left: "Saiu", expelled: "Expulso", banned: "Banido", unknown: "Saiu (motivo não anotado)",
};
export const ROLE_PT = { member: "Membro", senior: "Sênior", vicePresident: "Vice-presidente", president: "Presidente" };

/** AAAA-MM-DD no fuso do clube. */
export const dayOf = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: TZ });
/** Data só-dia (AAAA-MM-DD) como instante: meio-dia no horário de Brasília. */
export const dateMs = (iso) => (iso ? Date.parse(String(iso).length === 10 ? `${iso}T12:00:00-03:00` : iso) : null);

const histMap = (history) => new Map(((history && history.players) || []).map((p) => [p.tag, p]));
const last = (a) => (a && a.length ? a[a.length - 1] : null);

function tenureDays(joinedAt, leftAt, now) {
  const a = dateMs(joinedAt);
  if (a == null) return null;
  const b = leftAt ? dateMs(leftAt) : now;
  return b == null || b < a ? null : Math.round((b - a) / DAY);
}

/** Linha da lista "Jogadores": uma por pessoa conhecida (atuais + ex-membros da API + planilhas). */
export function listPlayers({ state, exMembers = [], history, metrics, events = [], now = Date.now() }) {
  const out = new Map();
  const H = histMap(history);
  const put = (tag, o) => out.set(tag, { ...(out.get(tag) || { tag }), ...o });

  for (const hp of H.values()) {
    const lt = last(hp.trophiesK);
    put(hp.tag, {
      name: hp.name, status: hp.status, role: hp.role, trophies: lt ? Math.round(lt[1] * 1000) : null, trophiesApprox: true,
      joinedAt: hp.joinedAt || null, leftAt: hp.leftAt || null, noTag: Boolean(hp.noTag),
      hasHistory: true, exitType: hp.exitType || null, permaban: Boolean(hp.permaban), reason: hp.reason || null,
      leftSuspect: Boolean(hp.leftSuspect), leftRaw: hp.leftRaw || null,
    });
  }
  for (const x of exMembers) {
    if (!x || typeof x.tag !== "string") continue;
    const prev = out.get(x.tag) || {};
    const leftMs = x.left_at ? Date.parse(x.left_at) : null;
    put(x.tag, {
      name: x.name || prev.name,
      status: prev.status && prev.status !== "member" ? prev.status : "left",
      role: x.last_role || prev.role,
      trophies: x.trophies_at_exit ?? prev.trophies ?? null, trophiesApprox: x.trophies_at_exit == null ? prev.trophiesApprox : false,
      joinedAt: prev.joinedAt || (x.first_joined_at ? dayOf(Date.parse(x.first_joined_at)) : null),
      leftAt: leftMs ? dayOf(leftMs) : prev.leftAt || null, hasApi: true, exApi: x,
    });
  }
  const mem = (state && state.members) || {};
  for (const [tag, m] of Object.entries(mem)) {
    const prev = out.get(tag) || {};
    const mt = (metrics && metrics.get(tag)) || {};
    put(tag, {
      name: m.name, status: "member", role: m.role, trophies: m.trophies, trophiesApprox: false,
      joinedAt: prev.joinedAt || (mt.joinedAt ? String(mt.joinedAt).slice(0, 10) : null), leftAt: null, hasApi: true,
      exitType: null, permaban: false,
    });
  }
  // A coleta pela API manda em quem está no clube AGORA. Quem consta como membro na última planilha
  // (ou só aparece em eventos de saída) mas não está mais no estado atual saiu: vai para os ex-membros,
  // mesmo que o arquivo de ex-membros ainda não tenha sido regerado.
  if (state && state.members) {
    const leftEvent = new Map();
    for (const e of events) {
      if (e && e.type === "member_left" && typeof e.tag === "string" && Date.parse(e.ts) <= now) {
        const prev = leftEvent.get(e.tag);
        if (!prev || e.ts > prev.ts) leftEvent.set(e.tag, e);
      }
    }
    for (const [tag, r] of out) {
      if (mem[tag]) continue;
      const ev = leftEvent.get(tag);
      if (r.status === "member") {
        r.status = "left";
        r.exitType = null;
      }
      if (ev && !r.leftAt) r.leftAt = dayOf(Date.parse(ev.ts));
    }
    for (const [tag, ev] of leftEvent) { // saiu, mas não existe nem na planilha nem no arquivo de ex-membros
      if (mem[tag] || out.has(tag)) continue;
      put(tag, {
        name: ev.name, status: "left", role: ev.role, trophies: ev.trophies ?? null, trophiesApprox: false,
        joinedAt: null, leftAt: dayOf(Date.parse(ev.ts)), hasApi: true,
      });
    }
  }
  const rows = [...out.values()];
  for (const r of rows) {
    r.tenureDays = tenureDays(r.joinedAt, r.leftAt, now);
    r.status = r.status || "unknown";
    r.name = r.name || r.tag;
  }
  rows.sort((a, b) => (a.status === "member" ? 0 : 1) - (b.status === "member" ? 0 : 1) || (b.trophies || 0) - (a.trophies || 0));
  return rows;
}

/** Série exata de troféus pela API (eventos). Para ex-membros termina na saída. */
export function apiTrophySeries(events, tag, current, now) {
  const mine = events.filter((e) => e.tag === tag).sort((a, b) => (a.ts < b.ts ? -1 : 1));
  const pts = [];
  for (const e of mine) {
    const t = Date.parse(e.ts);
    if (e.type === "trophies_changed") {
      if (!pts.length) pts.push({ t: t - 1, v: e.old });
      pts.push({ t, v: e.new });
    } else if (e.type === "member_joined" || e.type === "member_left") {
      pts.push({ t, v: e.trophies });
    }
  }
  if (current != null) pts.push({ t: now, v: current });
  return pts.filter((p) => typeof p.v === "number");
}

/** Detalhes completos de uma pessoa (ou null se a tag é desconhecida). */
export function playerDetail({ tag, state, exMembers = [], history, metrics, events = [], now = Date.now() }) {
  const row = listPlayers({ state, exMembers, history, metrics, events, now }).find((r) => r.tag === tag);
  if (!row) return null;
  const hp = histMap(history).get(tag) || null;
  const ex = exMembers.find((x) => x && x.tag === tag) || null;
  const apiMember = state && state.members ? state.members[tag] || null : null;
  const mine = events.filter((e) => e.tag === tag);

  const names = [];
  const add = (n) => { if (n && !names.includes(n)) names.push(n); };
  (hp ? hp.names : []).forEach(add);
  (ex ? ex.names || [] : []).forEach(add);
  mine.filter((e) => e.type === "name_changed").forEach((e) => { add(e.old); add(e.new); });
  add(row.name);

  const histSeries = hp ? hp.trophiesK.map(([t, k]) => ({ t, v: Math.round(k * 1000) })) : [];
  const apiSeries = apiTrophySeries(events, tag, apiMember ? apiMember.trophies : null, now);

  const detail = {
    ...row, names, hp, ex, metrics: (metrics && metrics.get(tag)) || null,
    notes: hp ? hp.notes : [], reason: hp ? hp.reason : null,
    exitType: hp ? hp.exitType || null : null, exitCount: hp ? hp.exitCount || 0 : 0, permaban: hp ? Boolean(hp.permaban) : false,
    leftApprox: hp ? Boolean(hp.leftApprox) : false, leftRaw: hp ? hp.leftRaw || null : null, leftSuspect: hp ? Boolean(hp.leftSuspect) : false,
    pastExit: hp ? hp.pastExit || null : null,
    firstSeen: hp ? hp.firstSeen : null,
    histSeries, apiSeries,
  };
  detail.timeline = timeline(detail, mine);
  return detail;
}

/** Linha do tempo (mais recente primeiro). Datas só-dia vêm das planilhas; as outras, da coleta. */
export function timeline(d, apiEvents) {
  const items = [];
  const push = (t, kind, text, approx = false) => { if (t != null && !Number.isNaN(t)) items.push({ t, kind, text, approx }); };

  if (d.joinedAt) push(dateMs(d.joinedAt), "join", "Entrou no clube");
  if (d.hp) {
    const roles = d.hp.roles || [];
    roles.forEach(([t, r], i) => push(t, "role", i ? `Cargo: ${ROLE_PT[r] || r}` : `Cargo na primeira planilha: ${ROLE_PT[r] || r}`, true));
    if (d.pastExit && d.pastExit.leftAt) {
      const p = d.pastExit;
      push(dateMs(p.leftAt), "leave", `${STATUS_PT[p.exitType === "unknown" ? "unknown" : p.exitType] || "Saiu"} (antes de voltar)${p.reason ? ` · ${p.reason}` : ""}`, p.leftApprox);
    }
    if (d.hp.firstSeen) push(Date.parse(d.hp.firstSeen), "seen", "Primeira planilha em que aparece", true);
  }
  if (d.status !== "member" && d.leftAt) {
    const kind = d.exitType && d.exitType !== "unknown" ? STATUS_PT[d.exitType === "left" ? "left" : d.exitType] : "Saiu";
    const count = d.exitCount > 1 ? ` (${d.exitCount}ª vez)` : "";
    push(dateMs(d.leftAt), "leave", `${kind}${count}${d.permaban ? " · banimento permanente" : ""}${d.reason ? ` · ${d.reason}` : ""}`, d.leftApprox);
  }
  for (const e of apiEvents || []) {
    const t = Date.parse(e.ts);
    if (e.type === "member_joined") push(t, "join", "Entrou no clube (coleta)");
    else if (e.type === "member_left") push(t, "leave", "Saiu do clube (coleta)");
    else if (e.type === "role_changed") push(t, "role", `Cargo: ${ROLE_PT[e.old] || e.old} → ${ROLE_PT[e.new] || e.new}`);
    else if (e.type === "name_changed") push(t, "name", `Nome: ${e.old} → ${e.new}`);
  }
  return items.sort((a, b) => b.t - a.t);
}
