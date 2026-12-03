/**
 * READ-ONLY: why the biggest matches are scarce on the site.
 *
 *   1. coverage: fixtures per generation tier (last 7 days, next 2 days), how
 *      many got any pick and how many got a published free pick;
 *   2. bigClubFixtures: every fixture of a marquee club (last 3 days, next 2):
 *      ledger state, its picks, and where its best free pick ranks on its day;
 *   3. performance (90 days): settled published free singles by tier, by
 *      marquee-club involvement, and by confidence band within each;
 *   4. display: today's and tomorrow's published free singles in site order,
 *      with the tier of each.
 * Aggregates and public match names only; paid picks' text is never printed.
 *
 *   REQUIRE_READ_ONLY=1 npx tsx scripts/diagnose-big-matches.ts
 */
import { PrismaClient } from "@prisma/client";
import { isPaidOnlyProvenance } from "../src/lib/paidOnly";
import { generationTierOf } from "../src/lib/leagues";
import { comparePredictionsForDisplay } from "../src/lib/predictionOrdering";
import { lagosDateKey } from "../src/lib/lagosDate";
import { MARQUEE_CLUBS, FAVOURED_LEAGUES, favouredFromStandings, setDynamicFavoured } from "../src/lib/marqueeClubs";

const db = new PrismaClient();
const out = (section: string, data: unknown) => console.log(JSON.stringify({ section, ...(data as object) }));
const D = 86_400_000;

// API-Football team ids of the clubs readers come looking for.
const MARQUEE: Record<number, string> = { ...MARQUEE_CLUBS };
const isMarquee = (h?: number | null, a?: number | null) => (h != null && h in MARQUEE) || (a != null && a in MARQUEE);
const TOP_COMPS = new Set([2, 3, 848, 39, 140, 135, 78, 61]);
const tierOf = (id?: number | null) => generationTierOf(id) ?? "UNTIERED";
const isFree = (r: { provenance: string | null; categories: { category: string }[] }) =>
  !isPaidOnlyProvenance(r.provenance) && !r.categories.some((c) => c.category === "VIP" || c.category === "PREMIUM");

async function main() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await db.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: session is not read-only");
  }
  const now = new Date();

  // ── 0. standings-based favourites (league leaders, in-form teams) ─────────
  const tables = await db.leagueEnrichmentCache.findMany({
    where: { leagueApiId: { in: Object.keys(FAVOURED_LEAGUES).map(Number) } },
    select: { leagueApiId: true, fetchedAt: true, standingsJson: true },
  });
  const favouredIds: number[] = [];
  for (const id of Object.keys(FAVOURED_LEAGUES).map(Number)) {
    const t = tables.find((x) => x.leagueApiId === id);
    const rows = (t?.fetchedAt ? (t.standingsJson as Array<{ rank: number; teamId: number; teamName: string; form: string | null }> | null) : null) ?? [];
    const fav = favouredFromStandings(id, rows);
    favouredIds.push(...fav);
    out("favouredByStandings", { league: FAVOURED_LEAGUES[id].name, tableFetchedAt: t?.fetchedAt ?? null, tableRows: rows.length,
      favoured: rows.filter((r) => fav.includes(r.teamId)).map((r) => `${r.rank}. ${r.teamName} (${r.form ?? "-"})`) });
  }
  setDynamicFavoured(favouredIds);

  // ── 1. coverage by tier ────────────────────────────────────────────────────
  const fixtures = await db.upcomingFixture.findMany({ where: { kickoff: { gte: new Date(+now - 7 * D), lte: new Date(+now + 2 * D) } },
    select: { fixtureApiId: true, leagueApiId: true, leagueName: true, homeTeamApiId: true, awayTeamApiId: true, homeTeam: true, awayTeam: true, kickoff: true, status: true } });
  const preds = await db.prediction.findMany({
    where: { kickoff: { gte: new Date(+now - 8 * D), lte: new Date(+now + 3 * D) }, marketType: { not: "SAME_GAME_DOUBLE" } },
    select: { id: true, provenance: true, status: true, leagueApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, confidence: true, outcome: true,
      publishedAt: true, market: true, pick: true, marketType: true, categories: { select: { category: true } } },
  });
  const key = (h?: number | null, a?: number | null, k?: Date | null) => `${h}-${a}-${k ? k.toISOString().slice(0, 10) : ""}`;
  const byFixture = new Map<string, typeof preds>();
  for (const p of preds) { const k = key(p.homeTeamApiId, p.awayTeamApiId, p.kickoff); (byFixture.get(k) ?? byFixture.set(k, []).get(k)!).push(p); }
  const cov: Record<string, { fixtures: number; anyPick: number; publishedFree: number; publishedPaid: number; marqueeFixtures: number; marqueePublishedFree: number }> = {};
  for (const f of fixtures) {
    const t = TOP_COMPS.has(f.leagueApiId) ? "TOP_COMPETITIONS" : tierOf(f.leagueApiId);
    const c = (cov[t] ??= { fixtures: 0, anyPick: 0, publishedFree: 0, publishedPaid: 0, marqueeFixtures: 0, marqueePublishedFree: 0 });
    const ps = byFixture.get(key(f.homeTeamApiId, f.awayTeamApiId, f.kickoff)) ?? [];
    const pubFree = ps.some((p) => p.status === "PUBLISHED" && isFree(p));
    c.fixtures++; if (ps.length) c.anyPick++; if (pubFree) c.publishedFree++;
    if (ps.some((p) => p.status === "PUBLISHED" && !isFree(p))) c.publishedPaid++;
    if (isMarquee(f.homeTeamApiId, f.awayTeamApiId)) { c.marqueeFixtures++; if (pubFree) c.marqueePublishedFree++; }
  }
  out("coverage", { window: "last 7 days + next 2 days (UpcomingFixture)", note: "TOP_COMPETITIONS = UCL, UEL, UECL, Premier League, La Liga, Serie A, Bundesliga, Ligue 1 (also CORE)", byTier: cov });

  // Published free picks per Lagos day by tier: what readers actually saw.
  const shown: Record<string, Record<string, number>> = {};
  for (const p of preds) {
    if (p.status !== "PUBLISHED" || !isFree(p) || !p.kickoff) continue;
    const d = lagosDateKey(p.kickoff); const t = TOP_COMPS.has(p.leagueApiId ?? -1) ? "TOP_COMPETITIONS" : tierOf(p.leagueApiId);
    (shown[d] ??= {})[t] = (shown[d][t] ?? 0) + 1;
    if (isMarquee(p.homeTeamApiId, p.awayTeamApiId)) shown[d].marqueePicks = (shown[d].marqueePicks ?? 0) + 1;
  }
  out("publishedFreeByDayAndTier", { byDay: shown });

  // ── 2. marquee fixtures in detail ──────────────────────────────────────────
  const ledger = await db.generationAttempt.findMany({ where: { kickoff: { gte: new Date(+now - 4 * D), lte: new Date(+now + 3 * D) } },
    select: { fixtureApiId: true, status: true, attempts: true, lastError: true } });
  const ledgerByFixture = new Map(ledger.filter((l) => l.fixtureApiId != null).map((l) => [l.fixtureApiId!, l]));
  const dayRank = new Map<string, string[]>();
  for (const p of [...preds].filter((p) => p.status === "PUBLISHED" && isFree(p) && p.kickoff).sort((a, b) => comparePredictionsForDisplay({ ...a, outcome: "PENDING" }, { ...b, outcome: "PENDING" }))) {
    const d = lagosDateKey(p.kickoff!); (dayRank.get(d) ?? dayRank.set(d, []).get(d)!).push(p.id);
  }
  const mq = fixtures.filter((f) => isMarquee(f.homeTeamApiId, f.awayTeamApiId) && +f.kickoff >= +now - 3 * D).sort((a, b) => +a.kickoff - +b.kickoff);
  for (const f of mq) {
    const ps = byFixture.get(key(f.homeTeamApiId, f.awayTeamApiId, f.kickoff)) ?? [];
    const free = ps.filter((p) => p.status === "PUBLISHED" && isFree(p));
    const ranks = dayRank.get(lagosDateKey(f.kickoff)) ?? [];
    const best = free.map((p) => ranks.indexOf(p.id) + 1).filter((r) => r > 0).sort((a, b) => a - b)[0] ?? null;
    const l = ledgerByFixture.get(f.fixtureApiId);
    out("bigClubFixture", {
      match: `${f.homeTeam} v ${f.awayTeam}`, league: f.leagueName, tier: tierOf(f.leagueApiId), kickoff: f.kickoff.toISOString(),
      ledger: l ? { status: l.status, attempts: l.attempts, lastError: l.lastError?.slice(0, 140) ?? null } : null,
      picks: ps.map((p) => ({ status: p.status, free: isFree(p), cats: p.categories.map((c) => c.category), conf: p.confidence, market: isFree(p) ? `${p.market}: ${p.pick}` : p.marketType, outcome: p.outcome })),
      bestFreeRankOnDay: best, freePicksThatDay: ranks.length,
    });
  }

  // ── 3. performance, 90 days ───────────────────────────────────────────────
  const settled = await db.prediction.findMany({
    where: { status: "PUBLISHED", outcome: { in: ["WON", "LOST"] }, kickoff: { gte: new Date(+now - 90 * D) }, marketType: { not: "SAME_GAME_DOUBLE" } },
    select: { provenance: true, leagueApiId: true, homeTeamApiId: true, awayTeamApiId: true, confidence: true, outcome: true, odds: true, categories: { select: { category: true } } },
  });
  type Agg = { n: number; won: number; conf: number; oddsN: number; oddsSum: number; returnUnits: number };
  const add = (m: Record<string, Agg>, k: string, r: (typeof settled)[number]) => {
    const a = (m[k] ??= { n: 0, won: 0, conf: 0, oddsN: 0, oddsSum: 0, returnUnits: 0 });
    a.n++; a.conf += r.confidence; if (r.outcome === "WON") a.won++;
    if (r.odds && r.odds > 1) { a.oddsN++; a.oddsSum += r.odds; a.returnUnits += r.outcome === "WON" ? r.odds - 1 : -1; }
  };
  const fmt = (m: Record<string, Agg>) => Object.fromEntries(Object.entries(m).sort().map(([k, a]) => [k, {
    n: a.n, hitRate: Math.round((1000 * a.won) / a.n) / 10, meanConfidence: Math.round((10 * a.conf) / a.n) / 10,
    calibrationGap: Math.round((1000 * a.won) / a.n - (10 * a.conf) / a.n) / 10,
    withOdds: a.oddsN, meanOdds: a.oddsN ? Math.round((100 * a.oddsSum) / a.oddsN) / 100 : null, roiPctAtListedOdds: a.oddsN ? Math.round((1000 * a.returnUnits) / a.oddsN) / 10 : null,
  }]));
  const byTier: Record<string, Agg> = {}, byMarquee: Record<string, Agg> = {}, byTierBand: Record<string, Agg> = {}, byGroupBand: Record<string, Agg> = {};
  for (const r of settled.filter(isFree)) {
    const t = TOP_COMPS.has(r.leagueApiId ?? -1) ? "TOP_COMPETITIONS" : tierOf(r.leagueApiId);
    const g = isMarquee(r.homeTeamApiId, r.awayTeamApiId) ? "MARQUEE_CLUB" : TOP_COMPS.has(r.leagueApiId ?? -1) ? "TOP_COMP_OTHER" : "REST";
    const band = r.confidence >= 80 ? "80+" : r.confidence >= 75 ? "75-79" : r.confidence >= 70 ? "70-74" : r.confidence >= 65 ? "65-69" : "<65";
    add(byTier, t, r); add(byMarquee, g, r); add(byTierBand, `${t} ${band}`, r); add(byGroupBand, `${g} ${band}`, r);
  }
  out("performance90d", { note: "settled published free singles; hitRate excludes voids; calibrationGap = hitRate - meanConfidence", byTier: fmt(byTier), byMarquee: fmt(byMarquee) });
  out("performance90dByBand", { byTierBand: fmt(byTierBand), byGroupBand: fmt(byGroupBand) });

  // ── 4. what the site shows, in order ──────────────────────────────────────
  for (const day of [lagosDateKey(now), lagosDateKey(new Date(+now + D))]) {
    const rows = preds.filter((p) => p.status === "PUBLISHED" && isFree(p) && p.kickoff && lagosDateKey(p.kickoff) === day)
      .sort((a, b) => comparePredictionsForDisplay({ ...a, outcome: "PENDING" }, { ...b, outcome: "PENDING" }));
    const fx = await db.upcomingFixture.findMany({ where: { kickoff: { gte: new Date(`${day}T00:00:00+01:00`), lt: new Date(+new Date(`${day}T00:00:00+01:00`) + D) } }, select: { homeTeamApiId: true, awayTeamApiId: true, homeTeam: true, awayTeam: true, leagueApiId: true } });
    out("display", { day, publishedFreeSingles: rows.length,
      top20: rows.slice(0, 20).map((p, i) => `${i + 1}. ${p.confidence}% ${tierOf(p.leagueApiId)}${TOP_COMPS.has(p.leagueApiId ?? -1) ? "/TOP" : ""}${isMarquee(p.homeTeamApiId, p.awayTeamApiId) ? "/MARQUEE" : ""} ${fixtures.find((f) => f.homeTeamApiId === p.homeTeamApiId && f.awayTeamApiId === p.awayTeamApiId)?.homeTeam ?? p.homeTeamApiId} v ${fixtures.find((f) => f.homeTeamApiId === p.homeTeamApiId && f.awayTeamApiId === p.awayTeamApiId)?.awayTeam ?? p.awayTeamApiId}`),
      marqueeFixturesThatDay: fx.filter((f) => isMarquee(f.homeTeamApiId, f.awayTeamApiId)).map((f) => `${f.homeTeam} v ${f.awayTeam}`),
      topCompetitionFixturesThatDay: fx.filter((f) => TOP_COMPS.has(f.leagueApiId)).length });
  }
}
main().catch((e) => { console.error(String(e?.message ?? e).slice(0, 500)); process.exit(1); }).finally(() => db.$disconnect());
