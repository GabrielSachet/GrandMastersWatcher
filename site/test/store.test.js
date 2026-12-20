import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore, parseCsv } from "../public/store.js";
import { toB64 } from "../public/crypto.js";

const NOW = Date.parse("2026-12-21T09:10:00Z");

const csv = [
  "Tag,Nome,Cargo,Troféus,Ganho 24h,Ganho 7d,Ganho 30d,Última mudança de troféus,Dias sem mudança,Status,Entrada registrada,Mudanças de cargo",
  "#A,Ana,Presidente,1000,30,50,50,2026-12-20 09:00,0.9,Ativo,,0",
  '#B,"Beto, o Grande",Membro,900,0,10,10,2026-12-16 09:00,4.9,Inativo (≥3 d),2026-12-19 09:00,1',
].join("\n") + "\n";

const bundle = {
  generatedAt: "2026-12-21T09:00:00Z",
  state: {
    club_tag: "#CLUB", club: { name: "Meu Clube", type: "inviteOnly", trophies: 1900 },
    members: {
      "#B": { name: "Beto, o Grande", role: "member", trophies: 900 },
      "#A": { name: "Ana", role: "president", trophies: 1000 },
      "#C": { name: "Caio", role: "member", trophies: 500 },
    },
  },
  membersCsv: csv,
  xlsxB64: toB64(new TextEncoder().encode("XLSXBYTES")),
  events: [
    { ts: "2026-11-20T10:00:00Z", type: "trophies_changed", tag: "#A", name: "Ana", old: 1, new: 2, delta: 1 },
    { ts: "2026-12-10T10:00:00Z", type: "member_joined", tag: "#B", name: "Beto, o Grande", role: "member", trophies: 800 },
    { ts: "2026-12-20T12:00:00Z", type: "trophies_changed", tag: "#A", name: "Ana", old: 970, new: 1000, delta: 30 },
    { ts: "2026-12-20T15:00:00Z", type: "member_left", tag: "#E", name: "Edu", role: "member", trophies: 880 },
    { ts: "2026-12-21T08:00:00Z", type: "name_changed", tag: "#A", old: "Ana", new: "Ana Maria" },
  ],
  reports: {
    daily: { "2026-12-20": "# d20", "2026-12-21": "# d21" },
    weekly: { "2026-W52": "# w52" },
  },
};
const store = () => createStore(bundle, () => NOW);

test("parseCsv lida com aspas, virgulas e quebras de linha", () => {
  assert.deepEqual(parseCsv('a,b\n"x, y","z ""q"""\n"l1\nl2",k\n'), [["a", "b"], ["x, y", 'z "q"'], ["l1\nl2", "k"]]);
});

test("members junta o estado atual com as metricas do CSV, ordenado por troféus", () => {
  const m = store().members();
  assert.equal(m.club.name, "Meu Clube");
  assert.equal(m.metricsAvailable, true);
  assert.deepEqual(m.members.map((x) => x.tag), ["#A", "#B", "#C"]);
  const beto = m.members[1];
  assert.equal(beto.name, "Beto, o Grande");
  assert.equal(beto.gain7d, 10);
  assert.equal(beto.daysIdle, 4.9);
  assert.equal(beto.status, "Inativo (≥3 d)");
  assert.equal(m.members[2].gain24h, undefined);
});

test("members sem CSV e sem estado", () => {
  const s = createStore({ ...bundle, membersCsv: null }, () => NOW);
  assert.equal(s.members().metricsAvailable, false);
  assert.equal(createStore({ state: null, events: [], reports: {} }).members(), null);
  assert.equal(createStore({ state: null }).hasData, false);
});

test("events: periodo, tipo, busca, ordem e limite", () => {
  const s = store();
  assert.deepEqual(s.events({ days: 7 }).events.map((e) => e.type), ["name_changed", "member_left", "trophies_changed"]);
  assert.equal(s.events({ days: 90 }).total, 5);
  assert.equal(s.events({ days: 90, type: "member_left" }).total, 1);
  assert.equal(s.events({ days: 90, q: "ana maria" }).total, 1); // acha pelo nome novo
  assert.equal(s.events({ days: 90, q: "#e" }).total, 1);         // acha pela tag
  assert.equal(s.events({ days: 90, type: "INVALIDO" }).total, 5);
  const lim = s.events({ days: 90, limit: 2 });
  assert.equal(lim.events.length, 2);
  assert.equal(lim.truncated, true);
  assert.equal(s.events({ days: "lixo" }).total, 3); // padrao: 7 dias
  assert.equal(s.events({ days: 9999 }).total, 5);   // limitado a 90
});

test("reports: lista em ordem decrescente e leitura segura", () => {
  const s = store();
  assert.deepEqual(s.reports(), { daily: ["2026-12-21", "2026-12-20"], weekly: ["2026-W52"] });
  assert.equal(s.report("daily", "2026-12-21"), "# d21");
  assert.equal(s.report("weekly", "2026-W52"), "# w52");
  for (const [k, n] of [["daily", "nada"], ["outro", "2026-12-21"], ["daily", "__proto__"], ["daily", "constructor"], ["daily", "toString"]]) {
    assert.equal(s.report(k, n), null, `${k}/${n}`);
  }
});

test("download: so os dois arquivos conhecidos", () => {
  const s = store();
  assert.match(s.download("membros.csv").type, /text\/csv/);
  assert.equal(new TextDecoder().decode(s.download("membros.csv").bytes), csv);
  assert.equal(new TextDecoder().decode(s.download("membros.xlsx").bytes), "XLSXBYTES");
  assert.equal(s.download("state.json"), null);
  assert.equal(s.download("__proto__"), null);
  assert.equal(createStore({ ...bundle, xlsxB64: null }, () => NOW).download("membros.xlsx"), null);
});

test("exMembers: lista valida, ignora itens invalidos e baixa o CSV", () => {
  const b = { ...bundle, exMembers: [{ tag: "#X", name: "Xis" }, null, { name: "sem tag" }, 5], exMembersCsv: "Tag\n#X\n" };
  const s = createStore(b, () => NOW);
  assert.deepEqual(s.exMembers(), { available: true, items: [{ tag: "#X", name: "Xis" }] });
  assert.equal(new TextDecoder().decode(s.download("ex-membros.csv").bytes), "Tag\n#X\n");
  // pacote antigo, sem o campo
  assert.deepEqual(store().exMembers(), { available: false, items: [] });
  assert.equal(store().download("ex-membros.csv"), null);
});
