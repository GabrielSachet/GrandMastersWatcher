import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import worker, { handleApi } from "../src/worker.js";
import { resetAuthCache } from "../src/auth.js";
import { clearDataCache, parseCsv } from "../src/data.js";

const NOW = Date.parse("2026-12-21T09:10:00Z");
const TEAM = "https://meuclube.cloudflareaccess.com";
const AUD = "aud-123";
const GH_TOKEN = "ghp_SEGREDO_DE_TESTE";

// ---------- dados simulados ----------

const csv = [
  "Tag,Nome,Cargo,Troféus,Ganho 24h,Ganho 7d,Ganho 30d,Última mudança de troféus,Dias sem mudança,Status,Entrada registrada,Mudanças de cargo",
  '#A,Ana,Presidente,1000,30,50,50,2026-12-20 09:00,0.9,Ativo,,0',
  '#B,"Beto, o Grande",Membro,900,0,10,10,2026-12-16 09:00,4.9,Inativo (≥3 d),2026-12-19 09:00,1',
].join("\n") + "\n";

const files = {
  "state.json": JSON.stringify({
    club_tag: "#CLUB",
    club: { name: "Meu Clube", type: "inviteOnly", trophies: 1900 },
    members: {
      "#B": { name: "Beto, o Grande", role: "member", trophies: 900 },
      "#A": { name: "Ana", role: "president", trophies: 1000 },
      "#C": { name: "<img src=x onerror=alert(1)>", role: "member", trophies: 500 },
    },
  }),
  "exports/membros.csv": csv,
  "exports/membros.xlsx": "XLSXBYTES",
  "events/2026-11.jsonl": [
    { ts: "2026-11-20T10:00:00Z", type: "trophies_changed", tag: "#A", name: "Ana", old: 1, new: 2, delta: 1 },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n",
  "events/2026-12.jsonl": [
    { ts: "2026-12-10T10:00:00Z", type: "member_joined", tag: "#B", name: "Beto, o Grande", role: "member", trophies: 800 },
    { ts: "2026-12-20T12:00:00Z", type: "trophies_changed", tag: "#A", name: "Ana", old: 970, new: 1000, delta: 30 },
    { ts: "2026-12-20T15:00:00Z", type: "member_left", tag: "#E", name: "Edu", role: "member", trophies: 880 },
    { ts: "2026-12-21T08:00:00Z", type: "name_changed", tag: "#A", old: "Ana", new: "Ana Maria" },
  ].map((e) => JSON.stringify(e)).join("\n") + "\nlinha corrompida\n",
  "reports/daily/2026-12-20.md": "# Relatório diário — 2026-12-20\n",
  "reports/daily/2026-12-21.md": "# Relatório diário — 2026-12-21\n",
  "reports/weekly/2026-W52.md": "# Relatório semanal\n",
};

function dirEntries(dir) {
  const prefix = dir + "/";
  return Object.keys(files).filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
    .map((p) => ({ name: p.slice(prefix.length), type: "file" }));
}

let calls = [];
let ghStatus = null; // forca um status de erro do GitHub

function makeFetch({ jwks } = {}) {
  return async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ url: String(url), init });
    if (u.host === "api.github.com") {
      const auth = init.headers?.Authorization;
      if (ghStatus) return new Response("x", { status: ghStatus });
      if (auth !== `Bearer ${GH_TOKEN}`) return new Response("bad credentials", { status: 401 });
      const path = decodeURIComponent(u.pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, ""));
      if (path in files) return new Response(files[path]);
      const list = dirEntries(path);
      if (list.length && /json/.test(init.headers.Accept) && !/raw/.test(init.headers.Accept)) return Response.json(list);
      return new Response("not found", { status: 404 });
    }
    if (u.href === `${TEAM}/cdn-cgi/access/certs`) {
      if (!jwks) return new Response("no", { status: 500 });
      return Response.json({ keys: [jwks] });
    }
    throw new Error("fetch inesperado: " + url);
  };
}

const devEnv = { ALLOW_INSECURE_DEV: "true", DATA_OWNER: "dono", DATA_GITHUB_TOKEN: GH_TOKEN };

const call = (path, env = devEnv, init = {}, fetchImpl = makeFetch()) =>
  handleApi(new Request("https://site.example" + path, init), env, { fetch: fetchImpl, now: () => NOW });

beforeEach(() => {
  clearDataCache();
  resetAuthCache();
  calls = [];
  ghStatus = null;
});

// ---------- CSV ----------

test("parseCsv lida com aspas, virgulas e quebras de linha", () => {
  const rows = parseCsv('a,b\n"x, y","z ""q"""\n"l1\nl2",k\n');
  assert.deepEqual(rows, [["a", "b"], ["x, y", 'z "q"'], ["l1\nl2", "k"]]);
});

// ---------- API ----------

test("/api/members junta o estado atual com as metricas do CSV", async () => {
  const r = await call("/api/members");
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.club.name, "Meu Clube");
  assert.equal(j.metricsAvailable, true);
  assert.deepEqual(j.members.map((m) => m.tag), ["#A", "#B", "#C"]); // por troféus
  const beto = j.members[1];
  assert.equal(beto.name, "Beto, o Grande");
  assert.equal(beto.gain7d, 10);
  assert.equal(beto.daysIdle, 4.9);
  assert.equal(beto.status, "Inativo (≥3 d)");
  assert.equal(j.members[2].gain24h, undefined); // sem metrica ainda
});

test("/api/members sem CSV continua funcionando", async () => {
  delete files["exports/membros.csv"];
  try {
    const j = await (await call("/api/members")).json();
    assert.equal(j.metricsAvailable, false);
    assert.equal(j.members.length, 3);
  } finally {
    files["exports/membros.csv"] = csv;
  }
});

test("/api/events filtra por periodo, tipo e busca, ordena e ignora linhas corrompidas", async () => {
  let j = await (await call("/api/events?days=7")).json();
  assert.deepEqual(j.events.map((e) => e.type), ["name_changed", "member_left", "trophies_changed"]);
  assert.equal(j.truncated, false);

  j = await (await call("/api/events?days=90")).json();
  assert.equal(j.total, 5); // inclui novembro e dezembro

  j = await (await call("/api/events?days=90&type=member_left")).json();
  assert.equal(j.total, 1);

  j = await (await call("/api/events?days=90&q=ana%20maria")).json();
  assert.equal(j.total, 1); // acha por nome novo

  j = await (await call("/api/events?days=90&type=INVALIDO")).json();
  assert.equal(j.total, 5); // tipo invalido e ignorado

  j = await (await call("/api/events?days=90&limit=2")).json();
  assert.equal(j.events.length, 2);
  assert.equal(j.truncated, true);
});

test("/api/events so abre os meses necessarios", async () => {
  await call("/api/events?days=1");
  const reads = calls.map((c) => c.url).filter((u) => u.includes("events/2026-"));
  assert.equal(reads.length, 1);
  assert.match(reads[0], /events\/2026-12\.jsonl/);
});

test("relatorios: listar, abrir e rejeitar nomes perigosos", async () => {
  const list = await (await call("/api/reports")).json();
  assert.deepEqual(list.daily, ["2026-12-21", "2026-12-20"]);
  assert.deepEqual(list.weekly, ["2026-W52"]);

  const ok = await call("/api/report?kind=daily&name=2026-12-21");
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("content-type"), /markdown/);
  assert.match(await ok.text(), /2026-12-21/);

  for (const bad of ["../state", "2026-12-21.md", "..%2Fstate.json", "x", ""]) {
    assert.equal((await call(`/api/report?kind=daily&name=${bad}`)).status, 400, bad);
  }
  assert.equal((await call("/api/report?kind=outro&name=2026-12-21")).status, 400);
  assert.equal((await call("/api/report?kind=daily&name=2020-01-01")).status, 404);
  assert.equal(calls.some((c) => c.url.includes("state.json") && c.url.includes("..")), false);
});

test("downloads: so arquivos conhecidos", async () => {
  const r = await call("/api/download/membros.csv");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-disposition"), /attachment; filename="membros\.csv"/);
  assert.match(r.headers.get("content-type"), /text\/csv/);

  const x = await call("/api/download/membros.xlsx");
  assert.match(x.headers.get("content-type"), /spreadsheetml/);
  assert.equal(await x.text(), "XLSXBYTES");

  for (const name of ["state.json", "..%2Fstate.json", "__proto__", "constructor", "toString"]) {
    assert.equal((await call(`/api/download/${name}`)).status, 404, name);
  }
});

test("metodos que nao sao GET e rotas desconhecidas", async () => {
  assert.equal((await call("/api/members", devEnv, { method: "POST", body: "{}" })).status, 405);
  assert.equal((await call("/api/members", devEnv, { method: "DELETE" })).status, 405);
  assert.equal((await call("/api/nada")).status, 404);
});

test("o token do GitHub vai so para o GitHub e nunca aparece nas respostas", async () => {
  const bodies = [];
  for (const p of ["/api/me", "/api/members", "/api/events?days=90", "/api/reports", "/api/report?kind=daily&name=2026-12-21", "/api/download/membros.csv"]) {
    const r = await call(p);
    bodies.push(await r.text());
    for (const [k, v] of r.headers) assert.equal(v.includes(GH_TOKEN), false, `header ${k}`);
  }
  assert.equal(bodies.some((b) => b.includes(GH_TOKEN)), false);
  assert.ok(calls.length > 0);
  assert.ok(calls.every((c) => new URL(c.url).host === "api.github.com"));
  assert.ok(calls.every((c) => c.init.headers.Authorization === `Bearer ${GH_TOKEN}`));
});

test("falhas do GitHub viram mensagens claras, sem vazar detalhes", async () => {
  ghStatus = 401;
  let r = await call("/api/members");
  assert.equal(r.status, 502);
  const msg = (await r.json()).error;
  assert.match(msg, /token/i);
  assert.equal(msg.includes(GH_TOKEN), false);

  clearDataCache();
  ghStatus = 500;
  r = await call("/api/members");
  assert.equal(r.status, 502);

  clearDataCache();
  ghStatus = null;
  r = await call("/api/members", { ALLOW_INSECURE_DEV: "true" }); // sem DATA_OWNER/token
  assert.equal(r.status, 500);
  assert.match((await r.json()).error, /DATA_OWNER/);
});

test("sem dados coletados: 404 amigavel", async () => {
  const saved = files["state.json"];
  delete files["state.json"];
  try {
    const r = await call("/api/members");
    assert.equal(r.status, 404);
  } finally {
    files["state.json"] = saved;
  }
});

test("rotas que nao sao /api vao para os arquivos estaticos", async () => {
  const env = { ASSETS: { fetch: async () => new Response("<html>") } };
  const r = await worker.fetch(new Request("https://site.example/"), env);
  assert.equal(await r.text(), "<html>");
});

// ---------- Autenticacao (Cloudflare Access) ----------

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const j64 = (o) => b64u(new TextEncoder().encode(JSON.stringify(o)));

async function newKey(kid) {
  const kp = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid, alg: "RS256", use: "sig" };
  return { priv: kp.privateKey, jwk };
}

async function makeJwt(priv, claims = {}, header = {}) {
  const h = { alg: "RS256", kid: "k1", typ: "JWT", ...header };
  const p = { aud: [AUD], iss: TEAM, email: "amigo@example.com", exp: Math.floor(NOW / 1000) + 3600, iat: Math.floor(NOW / 1000), ...claims };
  const data = `${j64(h)}.${j64(p)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", priv, new TextEncoder().encode(data));
  return `${data}.${b64u(sig)}`;
}

const prodEnv = { TEAM_DOMAIN: "meuclube.cloudflareaccess.com", POLICY_AUD: AUD, DATA_OWNER: "dono", DATA_GITHUB_TOKEN: GH_TOKEN };

test("Access: token valido passa e entrega o e-mail", async () => {
  const { priv, jwk } = await newKey("k1");
  const jwt = await makeJwt(priv);
  const r = await call("/api/me", prodEnv, { headers: { "cf-access-jwt-assertion": jwt } }, makeFetch({ jwks: jwk }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).email, "amigo@example.com");
});

test("Access: sem token, audience errado, expirado, emissor errado e algoritmo none sao recusados", async () => {
  const { priv, jwk } = await newKey("k1");
  const f = makeFetch({ jwks: jwk });
  const run = async (jwt) => (await call("/api/members", prodEnv, { headers: jwt ? { "cf-access-jwt-assertion": jwt } : {} }, f)).status;

  assert.equal(await run(null), 403);
  assert.equal(await run(await makeJwt(priv, { aud: ["outro"] })), 403);
  assert.equal(await run(await makeJwt(priv, { exp: Math.floor(NOW / 1000) - 3600 })), 403);
  assert.equal(await run(await makeJwt(priv, { iss: "https://outro.cloudflareaccess.com" })), 403);
  assert.equal(await run(`${j64({ alg: "none", typ: "JWT" })}.${j64({ aud: [AUD], exp: 9999999999, email: "x@y" })}.`), 403);
  assert.equal(await run("lixo"), 403);
  assert.equal(await run(await makeJwt(priv)), 200); // controle: o valido passa
});

test("Access: assinatura forjada ou payload adulterado e recusado", async () => {
  const { priv, jwk } = await newKey("k1");
  const atacante = await newKey("k1"); // mesmo kid, outra chave
  const f = makeFetch({ jwks: jwk });
  const run = async (jwt) => (await call("/api/members", prodEnv, { headers: { "cf-access-jwt-assertion": jwt } }, f)).status;

  assert.equal(await run(await makeJwt(atacante.priv)), 403);

  const valido = (await makeJwt(priv)).split(".");
  const adulterado = `${valido[0]}.${j64({ aud: [AUD], iss: TEAM, email: "invasor@x.com", exp: 9999999999 })}.${valido[2]}`;
  assert.equal(await run(adulterado), 403);
});

test("Access: sem TEAM_DOMAIN/POLICY_AUD o servidor recusa tudo (falha fechada)", async () => {
  const r = await call("/api/members", { DATA_OWNER: "dono", DATA_GITHUB_TOKEN: GH_TOKEN }, { headers: { "cf-access-jwt-assertion": "qualquer" } });
  assert.equal(r.status, 500);
  assert.equal(calls.length, 0); // nem chegou a ler o GitHub
});

test("Access: o aud pode ser string unica", async () => {
  const { priv, jwk } = await newKey("k1");
  const jwt = await makeJwt(priv, { aud: AUD });
  const r = await call("/api/me", prodEnv, { headers: { "cf-access-jwt-assertion": jwt } }, makeFetch({ jwks: jwk }));
  assert.equal(r.status, 200);
});
