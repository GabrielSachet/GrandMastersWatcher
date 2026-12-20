import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptJson, decryptJson, toB64, fromB64, WrongPasswordError } from "../public/crypto.js";

const IT = 1000; // iteracoes baixas so para os testes ficarem rapidos
const PASS = "uma senha bem longa 123";

test("ida e volta preserva o conteudo, inclusive acentos e emoji", async () => {
  const obj = { nome: "Zé 🔥 <b>x</b>", n: [1, 2, 3], nested: { ok: true } };
  const blob = await encryptJson(obj, PASS, { iterations: IT });
  assert.deepEqual(await decryptJson(blob, PASS), obj);
});

test("senha errada e recusada com erro especifico", async () => {
  const blob = await encryptJson({ a: 1 }, PASS, { iterations: IT });
  await assert.rejects(decryptJson(blob, "outra senha qualquer"), WrongPasswordError);
  await assert.rejects(decryptJson(blob, ""), WrongPasswordError);
});

test("arquivo adulterado e recusado", async () => {
  const blob = await encryptJson({ a: 1 }, PASS, { iterations: IT });
  const bytes = fromB64(blob.ct);
  bytes[bytes.length >> 1] ^= 1;
  await assert.rejects(decryptJson({ ...blob, ct: toB64(bytes) }, PASS), WrongPasswordError);
  await assert.rejects(decryptJson({ ...blob, iv: toB64(new Uint8Array(12)) }, PASS), WrongPasswordError);
});

test("formato invalido ou iteracoes absurdas sao recusados antes de gastar CPU", async () => {
  const blob = await encryptJson({ a: 1 }, PASS, { iterations: IT });
  for (const bad of [null, {}, { ...blob, v: 2 }, { ...blob, kdf: "x" }, { ...blob, iter: 1e12 }, { ...blob, iter: 0 }, { ...blob, ct: "" }]) {
    await assert.rejects(decryptJson(bad, PASS), /Formato/);
  }
});

test("cada cifragem usa sal e IV novos", async () => {
  const a = await encryptJson({ a: 1 }, PASS, { iterations: IT });
  const b = await encryptJson({ a: 1 }, PASS, { iterations: IT });
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
});

test("o texto original nao aparece no arquivo cifrado", async () => {
  const blob = await encryptJson({ segredo: "NOME-MUITO-ESPECIFICO-12345" }, PASS, { iterations: IT });
  assert.equal(JSON.stringify(blob).includes("NOME-MUITO-ESPECIFICO"), false);
  assert.equal(Buffer.from(blob.ct, "base64").includes("NOME-MUITO-ESPECIFICO"), false);
});

test("dados grandes (varios MB) funcionam, e a compressao reduz o tamanho", async () => {
  const events = Array.from({ length: 60000 }, (_, i) => ({ ts: `2026-12-${String(1 + (i % 28)).padStart(2, "0")}T10:00:00Z`, type: "trophies_changed", tag: "#A" + (i % 30), name: "Jogador " + (i % 30), old: i, new: i + 1, delta: 1 }));
  const raw = JSON.stringify(events).length;
  const blob = await encryptJson({ events }, PASS, { iterations: IT });
  assert.ok(raw > 5_000_000);
  assert.ok(blob.ct.length < raw / 5, `ct=${blob.ct.length} raw=${raw}`);
  assert.equal((await decryptJson(blob, PASS)).events.length, 60000);
});

test("base64 de binario grande", () => {
  const big = new Uint8Array(200000).map((_, i) => i % 251);
  assert.deepEqual(fromB64(toB64(big)), big);
});

test("o padrao de iteracoes e 600 mil (OWASP para PBKDF2-SHA256)", async () => {
  const blob = await encryptJson({ a: 1 }, PASS);
  assert.equal(blob.iter, 600000);
  assert.deepEqual(await decryptJson(blob, PASS), { a: 1 });
});
