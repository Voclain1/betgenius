/**
 * READ-ONLY: how many published picks a match shows, and which lanes put them there.
 *
 * For published rows kicking off in the last 7 days or the next 3:
 *   1. distribution: matches by number of FREE visible singles (combo bets,
 *      hidden combo legs and paid-only picks counted apart), per Lagos day;
 *   2. lanesOnCrowdedMatches: for matches with 3+ free singles, every free
 *      single's lane (generation intent), provenance, market, categories and
 *      how it was published (automatic or an administrator);
 *   3. laneTotals: free singles per lane, and how often each lane's pick was
 *      the 3rd+ on its match;
 *   4. overrides: administrator duplicate-publication overrides in the window.
 * Aggregates and free public text only (this repository is public): paid
 * picks are counted, never described.
 *
 *   REQUIRE_READ_ONLY=1 npx tsx scripts/diagnose-picks-per-match.ts [daysBack] [daysAhead]
 */
import { PrismaClient } from "@prisma/client";
import { isPaidOnlyProvenance } from "../src/lib/paidOnly";
import { lagosDateKey } from "../src/lib/lagosDate";

const db = new PrismaClient();
const out = (section: string, data: unknown) => console.log(JSON.stringify({ section, ...(data as object) }));
const D = 86_400_000;
const PAID = new Set(["VIP", "PREMIUM"]);

type Kind = "FREE_SINGLE" | "COMBO" | "PAID";
function kindOf(r: { marketType: string; provenance: string | null; categories: string[] }): Kind {
  if (r.marketType === "SAME_GAME_DOUBLE" || (r.categories.length > 0 && r.categories.every((c) => c === "SAME_GAME_DOUBLE"))) return "COMBO";
  if (isPaidOnlyProvenance(r.provenance) || (r.categories.length > 0 && r.categories.every((c) => PAID.has(c)))) return "PAID";
  return "FREE_SINGLE";
}
function laneOf(prompt: string | null | undefined): string {
  if (!prompt) return "NO_JOB(manual)";
  const m = prompt.match(/"intent":"([A-Z_]+)"/);
  const extra = [/"comboPass":true/.test(prompt) ? "comboPass" : "", /"rewrite/.test(prompt) ? "rewrite" : ""].filter(Boolean).join("+");
  return (m ? m[1] : "UNKNOWN") + (extra ? `(${extra})` : "");
}

async function main() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await db.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: session is not read-only");
  }
  const back = Number(process.argv[2] ?? 7), ahead = Number(process.argv[3] ?? 3);
  const now = Date.now();
  const rows = await db.prediction.findMany({
    where: { status: "PUBLISHED", kickoff: { gte: new Date(now - back * D), lte: new Date(now + ahead * D) } },
    select: {
      id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, homeTeam: true, awayTeam: true, leagueName: true,
      kickoff: true, marketType: true, market: true, pick: true, provenance: true, publishedAt: true, outcome: true,
      authorId: true, approvedById: true, approvedBy: { select: { role: true } },
      categories: { select: { category: true } }, aiJob: { select: { prompt: true } },
    },
  });

  const byMatch = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = r.fixtureApiId != null ? `f${r.fixtureApiId}` : `t${r.homeTeamApiId}-${r.awayTeamApiId}-${r.kickoff?.toISOString()}`;
    (byMatch.get(key) ?? byMatch.set(key, []).get(key)!).push(r);
  }

  // 1. distribution
  const dist: Record<string, Record<string, number>> = {};
  const crowded: { day: string; match: string; league: string | null; free: number; combo: number; paid: number; picks: unknown[] }[] = [];
  const laneTotals: Record<string, { free: number; thirdOrLater: number }> = {};
  for (const list of byMatch.values()) {
    const tagged = list.map((r) => ({ r, cats: r.categories.map((c) => c.category), lane: laneOf(r.aiJob?.prompt) }))
      .map((x) => ({ ...x, kind: kindOf({ marketType: x.r.marketType, provenance: x.r.provenance, categories: x.cats }) }));
    const free = tagged.filter((x) => x.kind === "FREE_SINGLE").sort((a, b) => +(a.r.publishedAt ?? 0) - +(b.r.publishedAt ?? 0));
    const day = list[0].kickoff ? lagosDateKey(list[0].kickoff) : "unknown";
    const bucket = free.length >= 5 ? "5+" : String(free.length);
    (dist[day] ??= {})[bucket] = (dist[day][bucket] ?? 0) + 1;
    free.forEach((x, i) => {
      const t = (laneTotals[x.lane] ??= { free: 0, thirdOrLater: 0 });
      t.free++; if (i >= 2) t.thirdOrLater++;
    });
    if (free.length >= 3) {
      crowded.push({
        day, match: `${list[0].homeTeam} v ${list[0].awayTeam}`, league: list[0].leagueName, free: free.length,
        combo: tagged.filter((x) => x.kind === "COMBO").length, paid: tagged.filter((x) => x.kind === "PAID").length,
        picks: free.map((x) => ({
          lane: x.lane, provenance: x.r.provenance, market: x.r.marketType, pick: `${x.r.market}: ${x.r.pick}`,
          categories: x.cats.join(","), outcome: x.r.outcome,
          publishedBy: x.r.approvedById == null ? "none" : x.r.approvedById === x.r.authorId ? "approver=author" : `user(${x.r.approvedBy?.role ?? "?"})`,
          publishedAt: x.r.publishedAt?.toISOString().slice(0, 16),
        })),
      });
    }
  }
  for (const day of Object.keys(dist).sort()) out("distribution", { day, matchesByFreeSingles: dist[day] });
  const totalMatches = [...byMatch.values()].length;
  out("summary", { window: `${back}d back, ${ahead}d ahead`, matches: totalMatches, publishedRows: rows.length, matchesWith3PlusFreeSingles: crowded.length });

  // 2. crowded matches
  crowded.sort((a, b) => b.free - a.free || a.day.localeCompare(b.day));
  for (const c of crowded.slice(0, 60)) out("crowdedMatch", c);

  // 3. lanes
  for (const [lane, t] of Object.entries(laneTotals).sort((a, b) => b[1].thirdOrLater - a[1].thirdOrLater)) out("laneTotals", { lane, ...t });

  // Which pairs of lanes most often share a crowded match.
  const combos: Record<string, number> = {};
  for (const c of crowded) {
    const key = (c.picks as { lane: string }[]).map((p) => p.lane).sort().join(" + ");
    combos[key] = (combos[key] ?? 0) + 1;
  }
  for (const [lanes, n] of Object.entries(combos).sort((a, b) => b[1] - a[1]).slice(0, 25)) out("crowdedLaneMix", { lanes, matches: n });

  // Categories carried by the free singles on crowded matches.
  const catCount: Record<string, number> = {};
  for (const c of crowded) for (const p of c.picks as { categories: string }[]) for (const cat of p.categories.split(",")) catCount[cat] = (catCount[cat] ?? 0) + 1;
  out("crowdedCategories", catCount);

  // 4. overrides
  const overrides = await db.jobRun.count({ where: { job: "duplicate-publication-override", ranAt: { gte: new Date(now - back * D) } } });
  out("overrides", { duplicatePublicationOverrides: overrides });
}

main().then(() => db.$disconnect()).catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
