// Graficos em SVG puro (sem bibliotecas, compativel com a CSP do painel).
// Cores e estilos vem do style.css (classes), nunca de atributos style inline.

const NS = "http://www.w3.org/2000/svg";
const TZ = "America/Sao_Paulo";

function el(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : String(kid));
  return e;
}
function html(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

const nf = new Intl.NumberFormat("pt-BR");
export const fmtInt = (n) => nf.format(Math.round(n));
export const fmtSignedInt = (n) => (n > 0 ? "+" : "") + nf.format(Math.round(n));
const fmtDay = (ms) => new Date(ms).toLocaleDateString("pt-BR", { timeZone: TZ, day: "2-digit", month: "2-digit" });
const fmtHour = (ms) => new Date(ms).toLocaleTimeString("pt-BR", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fmtFull = (ms) => new Date(ms).toLocaleString("pt-BR", { timeZone: TZ, dateStyle: "short", timeStyle: "short" });

function niceStep(raw) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
function niceTicks(lo, hi, count = 4, integer = false) {
  if (lo === hi) { lo -= 1; hi += 1; }
  let step = niceStep((hi - lo) / count);
  if (integer) step = Math.max(1, Math.ceil(step));
  const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let v = a; v <= b + step / 2; v += step) ticks.push(v);
  return ticks;
}

/** Moldura comum: titulo, legenda, area do grafico, tooltip e "ver como tabela". */
function frame({ title, note, legend, tableHead, tableRows }) {
  const box = html("figure", "chart");
  box.append(html("figcaption", "chart-title", title));
  if (legend && legend.length > 1) {
    const lg = html("div", "legend");
    for (const l of legend) {
      const item = html("span", "legend-item");
      item.append(el("svg", { width: 12, height: 12, "aria-hidden": "true" }, el("rect", { width: 12, height: 12, rx: 3, class: l.cls })), l.name);
      lg.append(item);
    }
    box.append(lg);
  }
  const area = html("div", "chart-area");
  const tip = html("div", "tip");
  tip.hidden = true;
  box.append(area);
  area.append(tip);
  if (note) box.append(html("p", "muted", note));
  if (tableRows) {
    const det = html("details", "chart-table");
    det.append(html("summary", "", "Ver como tabela"));
    const t = html("table");
    const thead = html("thead"), tr = html("tr");
    for (const c of tableHead) tr.append(html("th", "", c));
    thead.append(tr);
    const tb = html("tbody");
    for (const r of tableRows) {
      const row = html("tr");
      r.forEach((c, i) => row.append(html("td", i ? "num" : "", c)));
      tb.append(row);
    }
    t.append(thead, tb);
    const wrap = html("div", "table-wrap");
    wrap.append(t);
    det.append(wrap);
    box.append(det);
  }
  return { box, area, tip };
}

function showTip(area, tip, lines, clientX, clientY) {
  tip.replaceChildren(...lines.map((l, i) => html("div", i ? "tip-line" : "tip-head", l)));
  tip.hidden = false;
  const r = area.getBoundingClientRect();
  const w = tip.offsetWidth;
  let x = clientX - r.left + 12;
  if (x + w > r.width) x = clientX - r.left - w - 12;
  tip.style.left = Math.max(0, x) + "px";
  tip.style.top = Math.max(0, clientY - r.top - 36) + "px";
}

// ---------------------------------------------------------------------------
// Linha (ou degrau) com varias series
// ---------------------------------------------------------------------------

/**
 * series: [{ name, cls, points: [{t, v}], step }]  (cls = s1..s8, cor do style.css)
 * marks: [{ t, label }] linhas verticais tracejadas (ex.: reset de temporada)
 */
export function lineChart({ title, note, series, marks = [], valueFmt = fmtInt, yMin = null }) {
  const W = 640, H = 260, L = 58, R = 16, T = 12, B = 28;
  const all = series.flatMap((s) => s.points);
  const { box, area, tip } = frame({
    title, note, legend: series.map((s) => ({ name: s.name, cls: s.cls })),
    tableHead: ["Quando", ...series.map((s) => s.name)],
    tableRows: tableForSeries(series, valueFmt),
  });
  if (all.length < 2) { area.append(html("p", "empty", "Ainda não há pontos suficientes.")); return box; }

  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
  let lo = Math.min(...all.map((p) => p.v)), hi = Math.max(...all.map((p) => p.v));
  if (yMin != null) lo = Math.min(lo, yMin);
  const pad = (hi - lo) * 0.08 || 1;
  const ticks = niceTicks(yMin != null ? Math.max(yMin, lo - pad) : lo - pad, hi + pad);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const X = (t) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const Y = (v) => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);

  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "plot", role: "img", "aria-label": title });
  for (const v of ticks) {
    svg.append(el("line", { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: "grid" }),
      el("text", { x: L - 8, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, fmtInt(v)));
  }
  const span = t1 - t0;
  const xfmt = span <= 2 * 86400000 ? fmtHour : fmtDay;
  for (let i = 0; i <= 4; i++) {
    const t = t0 + (span * i) / 4;
    svg.append(el("text", { x: X(t), y: H - 8, class: "tick", "text-anchor": i === 0 ? "start" : i === 4 ? "end" : "middle" }, xfmt(t)));
  }
  for (const m of marks) {
    if (m.t < t0 || m.t > t1) continue;
    svg.append(el("line", { x1: X(m.t), x2: X(m.t), y1: T, y2: H - B, class: "mark-line" }, el("title", {}, m.label)));
  }
  for (const s of series) {
    let d = "";
    s.points.forEach((p, i) => {
      if (i === 0) d = `M${X(p.t).toFixed(1)} ${Y(p.v).toFixed(1)}`;
      else if (s.step) d += `H${X(p.t).toFixed(1)}V${Y(p.v).toFixed(1)}`;
      else d += `L${X(p.t).toFixed(1)} ${Y(p.v).toFixed(1)}`;
    });
    svg.append(el("path", { d, class: `line ${s.cls}` }));
  }
  const cross = el("line", { y1: T, y2: H - B, class: "cross", visibility: "hidden" });
  const dots = series.map((s) => el("circle", { r: 4, class: `dot ${s.cls}`, visibility: "hidden" }));
  svg.append(cross, ...dots);
  const hit = el("rect", { x: L, y: T, width: W - L - R, height: H - T - B, class: "hit" });
  svg.append(hit);

  function valueAt(s, t) { // degrau: ultimo ponto <= t; linha: ponto mais proximo (null fora do alcance da serie)
    const slack = (t1 - t0) * 0.02;
    if (t < s.points[0].t - slack || t > s.points[s.points.length - 1].t + slack) return null;
    let best = s.points[0];
    for (const p of s.points) { if (p.t <= t) best = p; else break; }
    if (!s.step) {
      let d = Infinity;
      for (const p of s.points) { const dd = Math.abs(p.t - t); if (dd < d) { d = dd; best = p; } }
    }
    return best;
  }
  hit.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const t = t0 + ((px - L) / (W - L - R)) * (t1 - t0);
    const lines = [fmtFull(t)];
    series.forEach((s, i) => {
      const p = valueAt(s, t);
      if (!p) { dots[i].setAttribute("visibility", "hidden"); return; }
      dots[i].setAttribute("cx", X(p.t));
      dots[i].setAttribute("cy", Y(p.v));
      dots[i].setAttribute("visibility", "visible");
      lines.push((series.length > 1 ? s.name + ": " : "") + valueFmt(p.v));
    });
    cross.setAttribute("x1", px); cross.setAttribute("x2", px);
    cross.setAttribute("visibility", "visible");
    showTip(area, tip, lines, e.clientX, e.clientY);
  });
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
    dots.forEach((d) => d.setAttribute("visibility", "hidden"));
  });
  area.prepend(svg);
  return box;
}

function tableForSeries(series, fmt) {
  if (series.length > 1) { // series com pontos em instantes diferentes: uma linha por ponto
    const rows = series.flatMap((s, si) => s.points.map((p) => ({ t: p.t, si, v: p.v })))
      .sort((a, b) => b.t - a.t).slice(0, 300);
    return rows.map((r) => [fmtFull(r.t), ...series.map((_, i) => (i === r.si ? fmt(r.v) : ""))]);
  }
  const first = series[0] ? series[0].points : [];
  const step = Math.max(1, Math.ceil(first.length / 200)); // tabela enxuta
  const rows = [];
  for (let i = first.length - 1; i >= 0; i -= step) {
    rows.push([fmtFull(first[i].t), ...series.map((s) => {
      const p = s.points[Math.min(i, s.points.length - 1)];
      return p ? fmt(p.v) : "";
    })]);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Barras verticais (agrupadas, com valores negativos)
// ---------------------------------------------------------------------------

/** cats: [{ label, tip, bars: [{ v, cls, name }] }] */
export function barChart({ title, note, cats, legend, valueFmt = fmtInt, integer = false }) {
  const W = 640, H = 240, L = 58, R = 16, T = 12, B = 28;
  const { box, area, tip } = frame({
    title, note, legend,
    tableHead: ["Dia", ...(cats[0] ? cats[0].bars.map((b) => b.name) : [])],
    tableRows: cats.slice().reverse().map((c) => [c.label, ...c.bars.map((b) => valueFmt(b.v))]),
  });
  const vals = cats.flatMap((c) => c.bars.map((b) => b.v));
  if (!cats.length || vals.every((v) => v === 0)) { area.append(html("p", "empty", "Sem dados no período.")); return box; }
  const ticks = niceTicks(Math.min(0, ...vals), Math.max(0, ...vals), 4, integer);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const Y = (v) => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
  const plotW = W - L - R, slot = plotW / cats.length;
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "plot", role: "img", "aria-label": title });
  for (const v of ticks) {
    svg.append(el("line", { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: v === 0 ? "axis" : "grid" }),
      el("text", { x: L - 8, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, fmtInt(v)));
  }
  const every = Math.ceil(cats.length / 8);
  cats.forEach((c, i) => {
    const gx = L + i * slot, inner = slot * 0.72, n = c.bars.length, bw = Math.max(2, (inner - (n - 1) * 2) / n);
    c.bars.forEach((b, j) => {
      if (!b.v) return;
      const x = gx + (slot - inner) / 2 + j * (bw + 2);
      const top = Math.min(Y(b.v), Y(0)), h = Math.max(1, Math.abs(Y(b.v) - Y(0)));
      svg.append(el("rect", { x, y: top, width: bw, height: h, rx: Math.min(3, bw / 2), class: `bar ${b.cls}` }));
    });
    if (i % every === 0) svg.append(el("text", { x: gx + slot / 2, y: H - 8, class: "tick", "text-anchor": "middle" }, c.label));
    const hit = el("rect", { x: gx, y: T, width: slot, height: H - T - B, class: "hit" });
    hit.addEventListener("pointermove", (e) => showTip(area, tip,
      [c.tip || c.label, ...c.bars.map((b) => (c.bars.length > 1 ? b.name + ": " : "") + valueFmt(b.v))], e.clientX, e.clientY));
    hit.addEventListener("pointerleave", () => { tip.hidden = true; });
    svg.append(hit);
  });
  area.prepend(svg);
  return box;
}

// ---------------------------------------------------------------------------
// Barras horizontais (ranking)
// ---------------------------------------------------------------------------

/** rows: [{ label, v }] */
export function hbarChart({ title, note, rows, cls = "s1", valueFmt = fmtInt, empty = "Sem dados no período." }) {
  const { box, area } = frame({ title, note, tableHead: ["Nome", "Valor"], tableRows: rows.map((r) => [r.label, valueFmt(r.v)]) });
  if (!rows.length) { area.append(html("p", "empty", empty)); return box; }
  const rowH = 26, L = 150, R = 70, W = 640, T = 4;
  const H = T + rows.length * rowH + 4;
  const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1);
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "plot", role: "img", "aria-label": title });
  rows.forEach((r, i) => {
    const y = T + i * rowH, w = Math.max(2, (Math.abs(r.v) / max) * (W - L - R));
    const name = r.label.length > 20 ? r.label.slice(0, 19) + "…" : r.label;
    svg.append(
      el("text", { x: L - 8, y: y + 17, class: "tick label", "text-anchor": "end" }, name, el("title", {}, r.label)),
      el("rect", { x: L, y: y + 4, width: w, height: rowH - 10, rx: 3, class: `bar ${cls}` }),
      el("text", { x: L + w + 6, y: y + 17, class: "tick value" }, valueFmt(r.v)),
    );
  });
  area.prepend(svg);
  return box;
}

// ---------------------------------------------------------------------------
// Mini-linha para tabelas
// ---------------------------------------------------------------------------

export function sparkline(points, w = 90, h = 22) {
  const svg = el("svg", { viewBox: `0 0 ${w} ${h}`, width: w, height: h, class: "spark", role: "img", "aria-label": "Tendência de troféus" });
  if (!points || points.length < 2) return svg;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  let lo = Math.min(...points.map((p) => p.v)), hi = Math.max(...points.map((p) => p.v));
  if (lo === hi) { lo -= 1; hi += 1; }
  const X = (t) => 2 + ((t - t0) / (t1 - t0 || 1)) * (w - 4);
  const Y = (v) => 2 + (1 - (v - lo) / (hi - lo)) * (h - 4);
  const d = points.map((p, i) => `${i ? "L" : "M"}${X(p.t).toFixed(1)} ${Y(p.v).toFixed(1)}`).join("");
  const up = points[points.length - 1].v >= points[0].v;
  svg.append(el("path", { d, class: "spark-line " + (up ? "up" : "down") }));
  return svg;
}
