import test from "node:test";
import assert from "node:assert/strict";
import { clubSeries, memberSeries, dailySeries, topGainers, histogram, detectResets } from "../public/analytics.js";

const NOW = Date.parse("2026-12-20T12:00:00Z");
const DAY = 86400000;
const state = { members: { "#A": { name: "Ana", trophies: 130 }, "#B": { name: "Beto", trophies: 200 } } };
const tc = (ts, tag, old, nw) => ({ ts, type: "trophies_changed", tag, name: tag, old, new: nw, delta: nw - old });
const events = [
  tc("2026-12-19T10:00:00Z", "#A", 100, 120),
  tc("2026-12-20T09:00:00Z", "#A", 120, 130),
  { ts: "2026-12-20T09:00:00Z", type: "member_joined", tag: "#B", name: "Beto", role: "member", trophies: 200 },
];

test("clubSeries reconstrói o total para trás a partir do estado atual", () => {
  const s = clubSeries(state, events, NOW - 2 * DAY, NOW);
  assert.deepEqual(s.map((p) => p.v), [100, 120, 330, 330]);
  assert.equal(s[s.length - 1].t, NOW);
});

test("clubSeries: janela começando depois de eventos usa o valor vigente", () => {
  const s = clubSeries(state, events, Date.parse("2026-12-19T20:00:00Z"), NOW);
  assert.equal(s[0].v, 120);
  assert.equal(s[1].v, 330);
});

test("memberSeries sem eventos é linha reta no valor atual", () => {
  const s = memberSeries(state, [], "#B", NOW - DAY, NOW);
  assert.deepEqual(s.map((p) => p.v), [200, 200]);
});

test("memberSeries segue os eventos do jogador", () => {
  assert.deepEqual(memberSeries(state, events, "#A", NOW - 2 * DAY, NOW).map((p) => p.v), [100, 120, 130, 130]);
});

test("reset de temporada é detectado e ignorado nos saldos", () => {
  const rs = ["#1", "#2", "#3", "#4", "#5"].map((t) => tc("2026-12-18T08:00:00Z", t, 1000, 900));
  const resets = detectResets(rs, 10);
  assert.ok(resets.has("2026-12-18T08:00:00Z"));
  const d = dailySeries([...rs, ...events], resets, 3, NOW);
  assert.deepEqual(d.map((x) => x.net), [0, 20, 10]);
  assert.equal(d[2].joined, 1);
});

test("topGainers só considera quem ainda está no clube e ignora reset", () => {
  const g = topGainers(state, events, new Set(), NOW - 3 * DAY, NOW);
  assert.deepEqual(g, [{ tag: "#A", name: "Ana", delta: 30 }]);
});

test("histogram agrupa por faixa", () => {
  assert.deepEqual(histogram(state, 100).map((b) => b.count), [1, 1]);
  assert.deepEqual(histogram({ members: {} }), []);
});
