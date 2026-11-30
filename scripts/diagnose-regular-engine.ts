/**
 * READ-ONLY: what is the regular (ordinary) generator doing now that the early
 * lane covers fixtures first? Aggregates only (the repository is public). No
 * provider or model calls.
 *
 *   REQUIRE_READ_ONLY=1 npx tsx scripts/diagnose-regular-engine.ts
 */
import { PrismaClient } from "@prisma/client";
import { lagosDateKey } from "../src/lib/lagosDate";
import { generationTierOf } from "../src/lib/leagues";
import { parseTelemetryRow, utcDay } from "../src/lib/football/usage";

const db = new PrismaClient();
const H = 3_600_000, D = 24 * H;
const out = (section: string, data: unknown) => console.log(JSON.stringify({ section, ...(data as object) }));
const inc = (o: Record<string, number>, k: string, n = 1) => { o[k] = (o[k] ?? 0) + n; };

async function main() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await db.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: session is not read-only");
  }
  const now = new Date();
  // 1. The regular window (2-48h): every ledger fixture, its coverage and status.
  const from = new Date(+now + 2 * H), until = new Date(+now + 48 * H);
  const ledger = await db.generationAttempt.findMany({ where: { kickoff: { gte: from, lte: until } }, select: { fixtureApiId: true, matchKey: true, leagueApiId: true, status: true, kickoff: true, lastError: true, attempts: true } });
  const rows = await db.prediction.findMany({ where: { kickoff: { gte: from, lte: until } }, select: { fixtureApiId: true, status: true, aiJobId: true, provenance: true, marketType: true, categories: { select: { category: true } } } });
  const jobIds = [...new Set(rows.map((r) => r.aiJobId).filter((x): x is string => !!x))];
  const intent = new Map<string, string>();
  for (let i = 0; i < jobIds.length; i += 500)
    for (const j of await db.aIJob.findMany({ where: { id: { in: jobIds.slice(i, i + 500) } }, select: { id: true, prompt: true } })) {
      try { intent.set(j.id, JSON.parse(j.prompt)?.intent ?? "regular"); } catch { intent.set(j.id, "regular"); }
    }
  const byFx = new Map<number, typeof rows>();
  for (const r of rows) if (r.fixtureApiId != null) byFx.set(r.fixtureApiId, [...(byFx.get(r.fixtureApiId) ?? []), r]);
  const window: Record<string, number> = {}, errors: Record<string, number> = {};
  for (const l of ledger) {
    const tier = generationTierOf(l.leagueApiId) ?? "UNLISTED";
    const rs = l.fixtureApiId != null ? byFx.get(l.fixtureApiId) ?? [] : [];
    const lanes = new Set(rs.map((r) => (r.aiJobId ? (intent.get(r.aiJobId) === "EARLY_FREE" ? "early" : "regular") : "noJob")));
    const cover = rs.length === 0 ? "uncovered" : lanes.has("regular") ? (lanes.has("early") ? "early+regular" : "regular") : "earlyOnly";
    inc(window, `${tier}:${cover}:${l.status}`);
    if (rs.length === 0 && l.lastError) inc(errors, `${tier}:${l.status}:${l.lastError.replace(/\d+/g, "#").slice(0, 90)}`);
  }
  out("regularWindow", { from: from.toISOString(), until: until.toISOString(), fixtures: ledger.length, byTierCoverStatus: window, uncoveredErrors: errors });

  // 2. Recent ordinary runs: what scope and what they claimed.
  const runs = await db.jobRun.findMany({ where: { job: "generate-ordinary", ranAt: { gte: new Date(+now - 2 * D) } }, select: { ranAt: true, summary: true, detail: true } });
  const scopes: Record<string, number> = {}; let claimed = 0, created = 0;
  for (const r of runs) { const d = (r.detail ?? {}) as any; inc(scopes, `${d.coverage?.mode ?? "none"}:${(d.coverage?.allowedTiers ?? []).join("+")}`); claimed += d.claimed ?? 0; created += d.predictionsCreated ?? 0; }
  out("ordinaryRuns48h", { runs: runs.length, claimed, predictionsCreated: created, scopes });

  // 3. API budget by job, last 2 UTC days (telemetry rows).
  const days = [utcDay(new Date(+now - D)), utcDay(now)];
  const tele = await db.apiUsage.findMany({ where: { day: { startsWith: "#h" } }, select: { day: true, path: true, count: true } });
  const byJob: Record<string, Record<string, number>> = {};
  for (const t of tele) { const p = parseTelemetryRow(t); if (!p || !days.some((d) => p.hourUtc.startsWith(d))) continue; inc((byJob[p.hourUtc.slice(0, 10)] ??= {}), `${p.job}${p.outcome === "ok" || p.outcome === "empty" ? "" : ":" + p.outcome}`, p.count); }
  for (const d of Object.keys(byJob)) byJob[d] = Object.fromEntries(Object.entries(byJob[d]).sort((a, b) => b[1] - a[1]).slice(0, 18));
  out("apiByJob", { byJob });

  // 4. Combos and category supply per kickoff day (last 10 days + next 3).
  const span = await db.prediction.findMany({ where: { kickoff: { gte: new Date(+now - 10 * D), lte: new Date(+now + 3 * D) }, status: "PUBLISHED" }, select: { kickoff: true, marketType: true, categories: { select: { category: true } } } });
  const cats: Record<string, Record<string, number>> = {};
  for (const r of span) { const d = lagosDateKey(r.kickoff!); for (const c of r.categories) inc((cats[d] ??= {}), c.category); if (r.marketType === "SAME_GAME_DOUBLE") inc(cats[d] ??= {}, "combos(assembled)"); }
  out("categoriesByKickoffDay", { byDay: Object.fromEntries(Object.entries(cats).sort()) });
}
main().catch((e) => { console.error(String(e?.message ?? e).slice(0, 500)); process.exit(1); }).finally(() => db.$disconnect());
