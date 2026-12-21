// Gera o site publicavel: copia public/ e cria data.enc.json (dados criptografados).
//
// Uso:  SITE_PASSWORD='sua senha longa' node build/build-bundle.mjs --data ../data --out dist
// Nunca imprime nomes de jogadores nem a senha (o log do Actions e publico).

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encryptJson, toB64 } from "../public/crypto.js";

export const MIN_PASSWORD = 12;
const EVENT_DAYS = 90;
const MAX_DAILY = 120;
const MAX_WEEKLY = 60;
const MONTH_FILE = /^\d{4}-\d{2}\.jsonl$/;
const REPORT_FILE = /^\d{4}-(\d{2}-\d{2}|W\d{2})\.md$/;

async function readIf(p) {
  try { return await fs.readFile(p); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
}
async function listIf(p) {
  try { return await fs.readdir(p); } catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

export async function buildBundle(dataDir, now = Date.now()) {
  const stateBuf = await readIf(path.join(dataDir, "state.json"));
  const csvBuf = await readIf(path.join(dataDir, "exports", "membros.csv"));
  const xlsxBuf = await readIf(path.join(dataDir, "exports", "membros.xlsx"));
  const exCsvBuf = await readIf(path.join(dataDir, "exports", "ex-membros.csv"));
  const exJsonBuf = await readIf(path.join(dataDir, "exports", "ex-membros.json"));
  let exMembers = [];
  if (exJsonBuf) {
    try { const j = JSON.parse(exJsonBuf.toString("utf8")); if (Array.isArray(j)) exMembers = j; } catch { /* arquivo corrompido: ignora */ }
  }

  // Historico das planilhas manuais (gerado por import_history.py); opcional.
  let history = null;
  const histBuf = await readIf(path.join(dataDir, "history", "history.json"));
  if (histBuf) {
    try {
      const j = JSON.parse(histBuf.toString("utf8"));
      if (j && Array.isArray(j.players)) history = j;
    } catch { /* arquivo corrompido: ignora */ }
  }

  // Saude da coleta (ultimas rodadas do workflow), gerada na publicacao; opcional. Guarda so campos conhecidos.
  let health = null;
  const healthBuf = await readIf(path.join(dataDir, "health.json"));
  if (healthBuf) {
    try {
      const j = JSON.parse(healthBuf.toString("utf8"));
      if (j && Array.isArray(j.runs)) {
        const str = (v) => (typeof v === "string" ? v.slice(0, 40) : null);
        health = {
          fetchedAt: str(j.fetchedAt),
          runs: j.runs.slice(0, 30).map((r) => ({
            status: str(r.status), conclusion: str(r.conclusion), createdAt: str(r.createdAt), updatedAt: str(r.updatedAt), event: str(r.event),
          })),
        };
      }
    } catch { /* ignora arquivo corrompido */ }
  }

  const cutoff = now - EVENT_DAYS * 86400000;
  const events = [];
  for (const name of (await listIf(path.join(dataDir, "events"))).filter((n) => MONTH_FILE.test(n)).sort()) {
    const text = (await fs.readFile(path.join(dataDir, "events", name), "utf8"));
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev && typeof ev.ts === "string" && Date.parse(ev.ts) >= cutoff) events.push(ev);
    }
  }
  events.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));

  const reports = { daily: {}, weekly: {} };
  for (const [kind, max] of [["daily", MAX_DAILY], ["weekly", MAX_WEEKLY]]) {
    const names = (await listIf(path.join(dataDir, "reports", kind))).filter((n) => REPORT_FILE.test(n)).sort().reverse().slice(0, max);
    for (const n of names) reports[kind][n.slice(0, -3)] = await fs.readFile(path.join(dataDir, "reports", kind, n), "utf8");
  }

  return {
    v: 1,
    generatedAt: new Date(now).toISOString(),
    state: stateBuf ? JSON.parse(stateBuf.toString("utf8")) : null,
    membersCsv: csvBuf ? csvBuf.toString("utf8") : null,
    exMembers,
    history,
    health,
    exMembersCsv: exCsvBuf ? exCsvBuf.toString("utf8") : null,
    xlsxB64: xlsxBuf ? toB64(new Uint8Array(xlsxBuf)) : null,
    events,
    reports,
  };
}

export async function buildSite({ dataDir, outDir, publicDir, password, now = Date.now(), iterations }) {
  if (!password || [...password].length < MIN_PASSWORD) {
    throw new Error(`SITE_PASSWORD precisa ter pelo menos ${MIN_PASSWORD} caracteres (recomendado: 4 palavras aleatórias ou mais de 16 caracteres).`);
  }
  const bundle = await buildBundle(dataDir, now);
  const blob = await encryptJson(bundle, password, iterations ? { iterations } : undefined);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.cp(publicDir, outDir, { recursive: true });
  const json = JSON.stringify(blob);
  await fs.writeFile(path.join(outDir, "data.enc.json"), json);
  return {
    members: bundle.state ? Object.keys(bundle.state.members || {}).length : 0,
    events: bundle.events.length,
    exMembers: bundle.exMembers.length,
    history: bundle.history ? bundle.history.players.length : 0,
    daily: Object.keys(bundle.reports.daily).length,
    weekly: Object.keys(bundle.reports.weekly).length,
    bytes: Buffer.byteLength(json),
  };
}

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  try {
    const r = await buildSite({
      dataDir: path.resolve(arg("data", "data")),
      outDir: path.resolve(arg("out", "dist")),
      publicDir: path.resolve(here, "..", "public"),
      password: process.env.SITE_PASSWORD || "",
    });
    console.log(`ok: ${r.members} membros, ${r.events} eventos, ${r.exMembers} ex-membros, ${r.history} jogadores no histórico, ${r.daily} relatórios diários, ${r.weekly} semanais; pacote de ${(r.bytes / 1024).toFixed(0)} KB`);
  } catch (e) {
    console.error("erro:", e.message);
    process.exit(2);
  }
}
