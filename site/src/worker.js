import { authenticate } from "./auth.js";
import { DataStore, DataError, DOWNLOADS } from "./data.js";

const BASE_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8" },
  });
}

export async function handleApi(request, env, deps = {}) {
  const fetchImpl = deps.fetch || ((...a) => fetch(...a));
  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Método não permitido." }, 405);

  const auth = await authenticate(request, env, fetchImpl, deps.now ? deps.now() : Date.now());
  if (!auth.ok) return json({ error: auth.message }, auth.status);

  const url = new URL(request.url);
  const store = new DataStore(env, fetchImpl, deps.now);
  const p = url.searchParams;

  try {
    if (url.pathname === "/api/me") return json({ email: auth.email });
    if (url.pathname === "/api/members") return json(await store.members());
    if (url.pathname === "/api/events") {
      return json(await store.events({ days: p.get("days"), type: p.get("type"), q: p.get("q"), limit: p.get("limit") }));
    }
    if (url.pathname === "/api/reports") return json(await store.reports());
    if (url.pathname === "/api/report") {
      const text = await store.report(p.get("kind") || "", p.get("name") || "");
      return new Response(text, { headers: { ...BASE_HEADERS, "content-type": "text/markdown; charset=utf-8" } });
    }
    if (url.pathname.startsWith("/api/download/")) {
      const file = decodeURIComponent(url.pathname.slice("/api/download/".length));
      const spec = Object.prototype.hasOwnProperty.call(DOWNLOADS, file) ? DOWNLOADS[file] : null;
      if (!spec) return json({ error: "Arquivo não encontrado." }, 404);
      const body = await store.binary(spec.path);
      if (!body) return json({ error: "Arquivo ainda não gerado." }, 404);
      return new Response(body, {
        headers: {
          ...BASE_HEADERS,
          "content-type": spec.type,
          "content-disposition": `attachment; filename="${file}"`,
        },
      });
    }
    return json({ error: "Não encontrado." }, 404);
  } catch (e) {
    if (e instanceof DataError) return json({ error: e.message }, e.status);
    console.error("erro interno:", e && e.message);
    return json({ error: "Erro interno." }, 500);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
};
