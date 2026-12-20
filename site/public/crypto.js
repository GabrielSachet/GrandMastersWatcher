// Criptografia do pacote de dados: senha -> PBKDF2-SHA256 -> AES-256-GCM.
// O mesmo arquivo roda no Node (na hora de publicar) e no navegador (na hora de abrir).

const ITERATIONS = 600000;
const MAX_ITERATIONS = 5000000; // limite de sanidade ao ler um arquivo
const FORMAT = 1;
const AAD = new TextEncoder().encode("brawl-club-v1");
const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function fromB64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes, transform) {
  const stream = new Blob([bytes]).stream().pipeThrough(transform);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const gzip = (b) => pipe(b, new CompressionStream("gzip"));
const gunzip = (b) => pipe(b, new DecompressionStream("gzip"));

async function deriveKey(password, salt, iterations, usage) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, [usage],
  );
}

export async function encryptJson(obj, password, { iterations = ITERATIONS } = {}) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, iterations, "encrypt");
  const plain = await gzip(enc.encode(JSON.stringify(obj)));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, plain));
  return { v: FORMAT, kdf: "PBKDF2-SHA256", iter: iterations, salt: toB64(salt), iv: toB64(iv), ct: toB64(ct) };
}

export class WrongPasswordError extends Error {
  constructor() {
    super("Senha incorreta.");
    this.name = "WrongPasswordError";
  }
}

export async function decryptJson(blob, password) {
  if (!blob || blob.v !== FORMAT || blob.kdf !== "PBKDF2-SHA256" || !Number.isInteger(blob.iter)
      || blob.iter < 1 || blob.iter > MAX_ITERATIONS || !blob.salt || !blob.iv || !blob.ct) {
    throw new Error("Formato de dados desconhecido.");
  }
  const key = await deriveKey(password, fromB64(blob.salt), blob.iter, "decrypt");
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(blob.iv), additionalData: AAD }, key, fromB64(blob.ct));
  } catch {
    throw new WrongPasswordError(); // senha errada ou arquivo adulterado
  }
  return JSON.parse(dec.decode(await gunzip(new Uint8Array(plain))));
}
