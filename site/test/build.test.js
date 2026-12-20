import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { buildSite, buildBundle } from "../build/build-bundle.mjs";
import { decryptJson, WrongPasswordError } from "../public/crypto.js";
import { createStore } from "../public/store.js";

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(here, "..", "public");
const NOW = Date.parse("2026-12-21T09:10:00Z");
const PASS = "senha longa e unica 2026";
const SECRET_NAMES = ["Zé Fogo", "Ana Secreta", "Beto Escondido", "Xavier Saiu"];

async function makeData() {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bsdata-"));
  await fs.mkdir(path.join(d, "events"), { recursive: true });
  await fs.mkdir(path.join(d, "exports"), { recursive: true });
  await fs.mkdir(path.join(d, "reports", "daily"), { recursive: true });
  await fs.mkdir(path.join(d, "reports", "weekly"), { recursive: true });
  await fs.writeFile(path.join(d, "state.json"), JSON.stringify({
    club_tag: "#CLUB", club: { name: "Clube Teste", trophies: 100 },
    members: { "#A": { name: "Ana Secreta", role: "president", trophies: 60 }, "#B": { name: "Beto Escondido", role: "member", trophies: 40 } },
  }));
  await fs.writeFile(path.join(d, "exports", "membros.csv"), "Tag,Nome\n#A,Ana Secreta\n");
  await fs.writeFile(path.join(d, "exports", "membros.xlsx"), Buffer.from([0x50, 0x4b, 3, 4, 0, 255, 200]));
  await fs.writeFile(path.join(d, "exports", "ex-membros.csv"), "Tag,Nome (último)\n#X,Xavier Saiu\n");
  await fs.writeFile(path.join(d, "exports", "ex-membros.json"), JSON.stringify([
    { tag: "#X", name: "Xavier Saiu", last_role: "member", left_at: "2026-12-18T10:00:00Z", days_in_club: 3.5, times_joined: 1,
      was_member_before_collection: false, trophies_at_exit: 700, profile: { highestTrophies: 9000, club: null } },
  ]));
  await fs.writeFile(path.join(d, "events", "2026-08.jsonl"),
    JSON.stringify({ ts: "2026-08-01T10:00:00Z", type: "member_joined", tag: "#Z", name: "Zé Fogo", role: "member", trophies: 1 }) + "\n");
  await fs.writeFile(path.join(d, "events", "2026-12.jsonl"), [
    JSON.stringify({ ts: "2026-12-20T10:00:00Z", type: "trophies_changed", tag: "#A", name: "Ana Secreta", old: 50, new: 60, delta: 10 }),
    "isto não é json",
    "",
  ].join("\n"));
  await fs.writeFile(path.join(d, "reports", "daily", "2026-12-21.md"), "# Relatório de Beto Escondido\n");
  await fs.writeFile(path.join(d, "reports", "daily", "lixo.md"), "ignorado");
  await fs.writeFile(path.join(d, "reports", "weekly", "2026-W52.md"), "# Semana\n");
  return d;
}

async function allFilesText(dir) {
  const out = [];
  for (const f of await fs.readdir(dir, { recursive: true })) {
    const p = path.join(dir, f);
    if ((await fs.stat(p)).isFile()) out.push([f, await fs.readFile(p)]);
  }
  return out;
}

test("buildBundle: ignora eventos antigos, linhas corrompidas e relatorios com nome invalido", async () => {
  const d = await makeData();
  const b = await buildBundle(d, NOW);
  assert.equal(b.events.length, 1);            // agosto fica fora dos 90 dias
  assert.deepEqual(Object.keys(b.reports.daily), ["2026-12-21"]);
  assert.deepEqual(Object.keys(b.reports.weekly), ["2026-W52"]);
  assert.equal(b.state.club.name, "Clube Teste");
  assert.ok(b.xlsxB64.length > 0);
});

test("buildSite: gera o site, os dados abrem com a senha e nada legivel vaza", async () => {
  const d = await makeData();
  const out = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "bsout-")), "dist");
  const r = await buildSite({ dataDir: d, outDir: out, publicDir, password: PASS, now: NOW, iterations: 1000 });
  assert.equal(r.members, 2);

  const files = await allFilesText(out);
  const names = files.map(([f]) => f).sort();
  for (const must of ["index.html", "app.js", "crypto.js", "store.js", "md.js", "style.css", "data.enc.json"]) assert.ok(names.includes(must), must);

  // nenhum arquivo publicado contem nomes de jogadores, nome do clube, nem a senha
  for (const [f, buf] of files) {
    const text = buf.toString("utf8");
    for (const secret of [...SECRET_NAMES, "Clube Teste", PASS]) assert.equal(text.includes(secret), false, `${secret} em ${f}`);
  }

  const blob = JSON.parse(await fs.readFile(path.join(out, "data.enc.json"), "utf8"));
  const bundle = await decryptJson(blob, PASS);
  const store = createStore(bundle, () => NOW);
  assert.equal(store.members().club.name, "Clube Teste");
  assert.equal(store.report("daily", "2026-12-21"), "# Relatório de Beto Escondido\n");
  assert.equal(r.exMembers, 1);
  assert.equal(store.exMembers().items[0].name, "Xavier Saiu");
  assert.match(new TextDecoder().decode(store.download("ex-membros.csv").bytes), /#X,Xavier Saiu/);
  assert.deepEqual([...store.download("membros.xlsx").bytes], [0x50, 0x4b, 3, 4, 0, 255, 200]);
  await assert.rejects(decryptJson(blob, "senha errada mas longa"), WrongPasswordError);
});

test("buildBundle: ex-membros ausentes ou corrompidos viram lista vazia", async () => {
  const d = await makeData();
  await fs.writeFile(path.join(d, "exports", "ex-membros.json"), "{nao e json");
  assert.deepEqual((await buildBundle(d, NOW)).exMembers, []);
  await fs.rm(path.join(d, "exports", "ex-membros.json"));
  await fs.writeFile(path.join(d, "exports", "ex-membros.csv"), "x");
  assert.deepEqual((await buildBundle(d, NOW)).exMembers, []);
  await fs.writeFile(path.join(d, "exports", "ex-membros.json"), JSON.stringify({ nao: "lista" }));
  assert.deepEqual((await buildBundle(d, NOW)).exMembers, []);
});

test("buildSite: recusa senha curta ou vazia sem criar nada", async () => {
  const d = await makeData();
  const out = path.join(os.tmpdir(), "bsout-nao-deve-existir-" + Date.now());
  for (const bad of ["", "curta", "12345678901", undefined]) {
    await assert.rejects(buildSite({ dataDir: d, outDir: out, publicDir, password: bad, iterations: 1000 }), /pelo menos 12/);
  }
  await assert.rejects(fs.stat(out));
});

test("buildSite funciona sem dados ainda (site abre vazio)", async () => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bsempty-"));
  const out = path.join(d, "dist");
  const r = await buildSite({ dataDir: d, outDir: out, publicDir, password: PASS, now: NOW, iterations: 1000 });
  assert.equal(r.members, 0);
  const bundle = await decryptJson(JSON.parse(await fs.readFile(path.join(out, "data.enc.json"), "utf8")), PASS);
  assert.equal(createStore(bundle).members(), null);
});

test("linha de comando: usa SITE_PASSWORD, imprime so contagens e falha com senha curta", async () => {
  const d = await makeData();
  const out = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "bscli-")), "dist");
  const script = path.resolve(here, "..", "build", "build-bundle.mjs");

  const ok = await run("node", [script, "--data", d, "--out", out], { env: { ...process.env, SITE_PASSWORD: PASS } });
  assert.match(ok.stdout, /ok: 2 membros/);
  for (const secret of [...SECRET_NAMES, "Clube Teste", PASS]) assert.equal((ok.stdout + ok.stderr).includes(secret), false);

  await assert.rejects(run("node", [script, "--data", d, "--out", out], { env: { ...process.env, SITE_PASSWORD: "curta" } }),
    (e) => e.code === 2 && /pelo menos 12/.test(e.stderr) && !e.stderr.includes("curta\n"));
});
