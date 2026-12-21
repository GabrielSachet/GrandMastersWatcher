// Saude da coleta, a partir das últimas rodadas do workflow (capturadas na publicação do painel).

const ACTIVE = new Set(["in_progress", "queued", "waiting", "pending", "requested"]);
const NEUTRAL = new Set(["cancelled", "skipped", "neutral", "stale"]);
export const STALLED_AFTER_MS = 20 * 60 * 1000; // sem rodada ativa por mais de 20 min = parada
export const OLD_INFO_AFTER_MS = 90 * 60 * 1000; // o painel deveria ser republicado ao menos a cada 30 min

const ms = (v) => (typeof v === "string" ? Date.parse(v) : NaN);

export function summarizeHealth(health, now = Date.now()) {
  if (!health || !Array.isArray(health.runs) || !health.runs.length) return null;
  const fetchedAt = ms(health.fetchedAt);
  const ref = Number.isNaN(fetchedAt) ? now : fetchedAt;
  const runs = health.runs;
  const active = runs.some((r) => ACTIVE.has(r.status));
  const finished = runs.filter((r) => r.status === "completed");
  const failed = finished.filter((r) => r.conclusion && r.conclusion !== "success" && !NEUTRAL.has(r.conclusion));
  const ok = finished.filter((r) => r.conclusion === "success");
  const ends = finished.map((r) => ms(r.updatedAt)).filter((t) => !Number.isNaN(t));
  const lastEnd = ends.length ? Math.max(...ends) : null;
  const failEnds = failed.map((r) => ms(r.updatedAt)).filter((t) => !Number.isNaN(t));
  const lastFailureAt = failEnds.length ? Math.max(...failEnds) : null;
  const newest = finished.length ? finished[0] : null; // a API lista da mais nova para a mais antiga
  const stalled = !active && (lastEnd == null || ref - lastEnd > STALLED_AFTER_MS);
  const staleInfo = now - ref > OLD_INFO_AFTER_MS;

  let level = "ok";
  if (stalled) level = "bad";
  else if (staleInfo || (!active && newest && newest.conclusion !== "success" && !NEUTRAL.has(newest.conclusion))) level = "warn";
  return {
    level, active, stalled, staleInfo, fetchedAt: Number.isNaN(fetchedAt) ? null : fetchedAt,
    lastEnd, lastFailureAt, counts: { ok: ok.length, failed: failed.length, total: finished.length },
  };
}
