// Validacao do token do Cloudflare Access (Cf-Access-Jwt-Assertion).
// O Access ja barra quem nao esta na lista; aqui o Worker confere o token de novo,
// para que uma configuracao errada do Access nunca abra os dados.

const enc = new TextEncoder();
const dec = new TextDecoder();
const CERTS_TTL_MS = 10 * 60 * 1000;
const FORCE_REFRESH_MIN_MS = 60 * 1000;
const CLOCK_SKEW_S = 30;

function b64urlToBytes(s) {
  let b = s.replace(/-/g, "+").replace(/_/g, "/");
  while (b.length % 4) b += "=";
  const bin = atob(b);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlToJson(s) {
  return JSON.parse(dec.decode(b64urlToBytes(s)));
}

export function normalizeTeamDomain(d) {
  let t = String(d || "").trim();
  if (!t) return "";
  if (!/^https?:\/\//i.test(t)) t = "https://" + t;
  return t.replace(/\/+$/, "");
}

let cache = { url: "", keys: null, at: 0 };

export function resetAuthCache() {
  cache = { url: "", keys: null, at: 0 };
}

async function loadKeys(teamDomain, fetchImpl, force, now) {
  const fresh = cache.url === teamDomain && cache.keys && now - cache.at < CERTS_TTL_MS;
  if (fresh && !force) return cache.keys;
  // evita que um kid inventado force uma busca a cada requisicao
  if (force && cache.url === teamDomain && cache.keys && now - cache.at < FORCE_REFRESH_MIN_MS) return cache.keys;
  const res = await fetchImpl(`${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error("certs " + res.status);
  const body = await res.json();
  cache = { url: teamDomain, keys: Array.isArray(body.keys) ? body.keys : [], at: now };
  return cache.keys;
}

export async function verifyAccessJwt(token, { teamDomain, audience, fetchImpl = fetch, now = Date.now() }) {
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("formato");
  const header = b64urlToJson(parts[0]);
  const payload = b64urlToJson(parts[1]);
  if (header.alg !== "RS256") throw new Error("algoritmo");

  let keys = await loadKeys(teamDomain, fetchImpl, false, now);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await loadKeys(teamDomain, fetchImpl, true, now);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error("chave desconhecida");

  const key = await crypto.subtle.importKey(
    "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]), enc.encode(parts[0] + "." + parts[1]),
  );
  if (!ok) throw new Error("assinatura");

  const sec = Math.floor(now / 1000);
  if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_S < sec) throw new Error("expirado");
  if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_S > sec) throw new Error("ainda nao valido");
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(audience)) throw new Error("audience");
  if (payload.iss && normalizeTeamDomain(payload.iss) !== teamDomain) throw new Error("emissor");
  return payload;
}

// Devolve { ok: true, email } ou { ok: false, status, message }.
export async function authenticate(request, env, fetchImpl = fetch, now = Date.now()) {
  if (env.ALLOW_INSECURE_DEV === "true") return { ok: true, email: "dev@local" }; // so para testes locais

  const teamDomain = normalizeTeamDomain(env.TEAM_DOMAIN);
  const audience = String(env.POLICY_AUD || "").trim();
  if (!teamDomain || !audience) {
    return { ok: false, status: 500, message: "Autenticação não configurada (faltam TEAM_DOMAIN e POLICY_AUD)." };
  }
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return { ok: false, status: 403, message: "Acesso negado." };
  try {
    const payload = await verifyAccessJwt(token, { teamDomain, audience, fetchImpl, now });
    return { ok: true, email: String(payload.email || "") };
  } catch {
    return { ok: false, status: 403, message: "Acesso negado." };
  }
}
