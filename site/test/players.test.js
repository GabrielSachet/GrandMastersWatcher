import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildBundle } from "../build/build-bundle.mjs";
import { createStore } from "../public/store.js";
import { listPlayers, playerDetail, apiTrophySeries, dayOf } from "../public/players.js";

const NOW = Date.parse("2026-12-21T12:00:00Z");
const state = { club_tag: "#C", club: { name: "C", trophies: 3 }, members: {
  "#A": { name: "Ana", role: "senior", trophies: 55000 },
  "#R": { name: "Rita", role: "member", trophies: 40000 },
} };
const exMembers = [{ tag: "#X", name: "Xavi", last_role: "member", left_at: "2026-12-20T20:56:44Z", trophies_at_exit: 98321, names: ["Xavi"], first_joined_at: null }];
const history = { v: 1, snapshots: [], players: [
  { tag: "#A", name: "Ana", names: ["Aninha", "Ana"], status: "member", role: "senior", joinedAt: "2026-01-10", notes: ["amiga da Rita"],
    trophiesK: [[Date.parse("2026-06-01T12:00:00Z"), 50.1], [Date.parse("2026-07-01T12:00:00Z"), 52.4]], roles: [[Date.parse("2026-06-01T12:00:00Z"), "member"], [Date.parse("2026-07-01T12:00:00Z"), "senior"]],
    pig: [] },
  { tag: "#X", name: "Xavi", names: ["Xavi"], status: "expelled", exitType: "expelled", exitCount: 2, leftAt: "2026-12-20", reason: "3 dias off", permaban: false,
    joinedAt: "2026-12-07", trophiesK: [[Date.parse("2026-12-10T12:00:00Z"), 98.3]], roles: [], pig: [] },
  { tag: "sem-id:fulano", noTag: true, name: "Fulano", names: ["Fulano"], status: "unknown", exitType: "unknown", trophiesK: [], roles: [] },
  { tag: "#Z", name: "Zeca", names: ["Zeca", "Zequinha"], status: "left", exitType: "left", leftAt: "2026-03-01", joinedAt: "2026-02-01", trophiesK: [[1, 30]], roles: [], pig: [] },
] };
const events = [
  { ts: "2026-12-19T10:00:00Z", type: "trophies_changed", tag: "#A", name: "Ana", old: 54000, new: 55000, delta: 1000 },
  { ts: "2026-12-20T20:56:44Z", type: "member_left", tag: "#X", name: "Xavi", role: "member", trophies: 98321 },
  { ts: "2026-12-20T09:00:00Z", type: "name_changed", tag: "#A", old: "Aninha2", new: "Ana" },
];

test("listPlayers une API e planilhas, API manda no que é atual", () => {
  const rows = listPlayers({ state, exMembers, history, now: NOW });
  const by = Object.fromEntries(rows.map((r) => [r.tag, r]));
  assert.equal(rows.length, 5); // A, R, X, Z + um sem ID
  assert.equal(by["sem-id:fulano"].noTag, true);
  assert.equal(by["sem-id:fulano"].status, "unknown");
  assert.equal(by["#X"].exApi.tag, "#X");
  assert.equal(by["#A"].trophies, 55000);
  assert.equal(by["#A"].trophiesApprox, false);
  assert.equal(by["#R"].status, "member");
  assert.equal(by["#X"].status, "expelled"); // planilha sabe o tipo de saída; API só sabe que saiu
  assert.equal(by["#X"].trophies, 98321);
  assert.equal(by["#Z"].trophiesApprox, true);
  assert.equal(by["#Z"].trophies, 30000);
  assert.equal(by["#Z"].tenureDays, 28);
  assert.equal(rows[0].status, "member");
  assert.ok(rows.slice(0, 2).every((r) => r.status === "member"));
});

test("sem histórico, ex-membro da API aparece como 'Saiu'", () => {
  const rows = listPlayers({ state, exMembers, history: null, now: NOW });
  assert.equal(rows.find((r) => r.tag === "#X").status, "left");
  assert.equal(rows.find((r) => r.tag === "#X").leftAt, dayOf(Date.parse("2026-12-20T20:56:44Z")));
});

test("playerDetail junta nomes, séries e linha do tempo", () => {
  const d = playerDetail({ tag: "#A", state, exMembers, history, events, now: NOW });
  assert.deepEqual(d.names.slice(0, 2), ["Aninha", "Ana"]);
  assert.ok(d.names.includes("Aninha2"));
  assert.equal(d.histSeries[1].v, 52400);
  assert.equal(d.apiSeries.at(-1).v, 55000);
  assert.equal("pigSeries" in d, false);
  const kinds = d.timeline.map((t) => t.kind);
  assert.ok(kinds.includes("join") && kinds.includes("role") && kinds.includes("name"));
  for (let i = 1; i < d.timeline.length; i++) assert.ok(d.timeline[i - 1].t >= d.timeline[i].t);
});

test("playerDetail de quem saiu mostra a saída e a série da API termina nela", () => {
  const d = playerDetail({ tag: "#X", state, exMembers, history, events, now: NOW });
  assert.equal(d.exitCount, 2);
  assert.ok(d.timeline.some((t) => t.kind === "leave" && t.text.includes("Expulso") && t.text.includes("2ª vez")));
  assert.equal(d.apiSeries.at(-1).t, Date.parse("2026-12-20T20:56:44Z"));
  assert.equal(playerDetail({ tag: "#nope", state, exMembers, history, events, now: NOW }), null);
});

test("apiTrophySeries começa no valor antigo do primeiro evento", () => {
  const s = apiTrophySeries(events, "#A", 55000, NOW);
  assert.deepEqual(s.map((p) => p.v), [54000, 55000, 55000]);
});

test("store expõe players/player e funciona sem histórico", () => {
  const st = createStore({ state, events, exMembers, history, generatedAt: "x" }, () => NOW);
  assert.equal(st.players().length, 5);
  assert.equal(st.player("#Z").names.includes("Zequinha"), true);
  assert.deepEqual(st.playerNames("#Z"), ["Zeca", "Zequinha"]);
  const bare = createStore({ state, events: [], exMembers: [] }, () => NOW);
  assert.equal(bare.history(), null);
  assert.equal(bare.players().length, 2);
});

test("buildBundle inclui o histórico e ignora arquivo corrompido", async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bshist-"));
  await fs.mkdir(path.join(d, "history"), { recursive: true });
  await fs.writeFile(path.join(d, "state.json"), JSON.stringify(state));
  await fs.writeFile(path.join(d, "history", "history.json"), JSON.stringify(history));
  const b = await buildBundle(d, NOW);
  assert.equal(b.history.players.length, 4);
  await fs.writeFile(path.join(d, "history", "history.json"), "{quebrado");
  assert.equal((await buildBundle(d, NOW)).history, null);
  await fs.rm(d, { recursive: true, force: true });
});

test("quem acabou de sair vai para os ex-membros mesmo sem estar no arquivo de ex-membros", () => {
  // #L consta como membro na última planilha, já não está no estado atual e só existe um evento de saída
  const hist = { v: 1, players: [{ tag: "#L", name: "Lia", names: ["Lia"], status: "member", role: "member", joinedAt: "2026-01-01",
    trophiesK: [[Date.parse("2026-12-20T12:00:00Z"), 50.5]], roles: [], pig: [] }] };
  const evs = [{ ts: "2026-12-21T10:00:00Z", type: "member_left", tag: "#L", name: "Lia", role: "member", trophies: 50700 },
    { ts: "2026-12-21T11:00:00Z", type: "member_left", tag: "#N", name: "Novo", role: "senior", trophies: 33000 }];
  const rows = listPlayers({ state, exMembers: [], history: hist, events: evs, now: NOW });
  const by = Object.fromEntries(rows.map((r) => [r.tag, r]));
  assert.equal(by["#L"].status, "left");
  assert.equal(by["#L"].leftAt, "2026-12-21");
  assert.equal(by["#N"].status, "left"); // nem na planilha nem no arquivo: vem do evento
  assert.equal(by["#N"].trophies, 33000);
  assert.equal(by["#A"].status, "member");
  // quem voltou (está no estado atual) continua membro, mesmo com evento de saída antigo
  const back = listPlayers({ state, exMembers: [], history: null, events: [{ ts: "2026-12-10T10:00:00Z", type: "member_left", tag: "#A", name: "Ana", role: "member", trophies: 1 }], now: NOW });
  assert.equal(back.find((r) => r.tag === "#A").status, "member");
  // sem estado da API (só planilhas), nada muda
  assert.equal(listPlayers({ state: null, history: hist, now: NOW })[0].status, "member");
});

// ---- saúde da coleta ----
import { summarizeHealth } from "../public/health.js";

test("saúde: rodada ativa = ok, mesmo com falhas anteriores", () => {
  const t = "2026-12-21T12:00:00Z";
  const h = { fetchedAt: t, runs: [
    { status: "in_progress", conclusion: null, createdAt: "2026-12-21T11:58:00Z", updatedAt: "2026-12-21T11:58:00Z" },
    { status: "completed", conclusion: "failure", createdAt: "2026-12-21T10:50:00Z", updatedAt: "2026-12-21T11:57:00Z" },
    { status: "completed", conclusion: "success", createdAt: "2026-12-21T09:50:00Z", updatedAt: "2026-12-21T10:49:00Z" },
    { status: "completed", conclusion: "cancelled", createdAt: "2026-12-21T09:40:00Z", updatedAt: "2026-12-21T09:41:00Z" },
  ] };
  const s = summarizeHealth(h, Date.parse(t));
  assert.equal(s.level, "ok");
  assert.equal(s.active, true);
  assert.deepEqual(s.counts, { ok: 1, failed: 1, total: 3 }); // cancelada não conta como falha
});

test("saúde: sem rodada ativa há mais de 20 min = parada", () => {
  const h = { fetchedAt: "2026-12-21T12:00:00Z", runs: [{ status: "completed", conclusion: "success", updatedAt: "2026-12-21T11:20:00Z" }] };
  const s = summarizeHealth(h, Date.parse("2026-12-21T12:00:00Z"));
  assert.equal(s.stalled, true);
  assert.equal(s.level, "bad");
});

test("saúde: entre rodadas (poucos minutos) não alarma; dados antigos avisam; sem dados = null", () => {
  const h = { fetchedAt: "2026-12-21T12:00:00Z", runs: [{ status: "completed", conclusion: "success", updatedAt: "2026-12-21T11:55:00Z" }] };
  assert.equal(summarizeHealth(h, Date.parse("2026-12-21T12:01:00Z")).level, "ok");
  assert.equal(summarizeHealth(h, Date.parse("2026-12-21T14:00:00Z")).level, "warn");
  assert.equal(summarizeHealth(null), null);
  assert.equal(summarizeHealth({ runs: [] }), null);
});

test("buildBundle inclui a saúde só com campos conhecidos", async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bshealth-"));
  await fs.writeFile(path.join(d, "state.json"), JSON.stringify(state));
  await fs.writeFile(path.join(d, "health.json"), JSON.stringify({ fetchedAt: "2026-12-21T12:00:00Z", runs: [
    { status: "completed", conclusion: "success", createdAt: "a", updatedAt: "b", event: "workflow_dispatch", secret: "x" }] }));
  const b = await buildBundle(d, NOW);
  assert.deepEqual(Object.keys(b.health.runs[0]).sort(), ["conclusion", "createdAt", "event", "status", "updatedAt"]);
  await fs.rm(d, { recursive: true, force: true });
});
