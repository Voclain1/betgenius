/**
 * One-off clean-up (owner's request, 4 Dec 2026): every UPCOMING match that
 * shows more than two free picks keeps its two best by the site's own order
 * (a big club's favoured-result pick first, then administrator pins and the
 * display ranking) and the rest are
 * archived, so they leave every feed. Combo bets, hidden legs and paid-only
 * picks are never touched (src/lib/freeSingleCap.ts). Matches that have
 * kicked off are left alone: their picks are part of the track record.
 *
 * Dry run by default; pass --apply to write. Each match is changed in its own
 * transaction under the same per-match lock publication uses, and re-read
 * inside it. Prints only free public picks (this repository is public).
 *
 *   npx tsx scripts/trim-crowded-matches.ts            # dry run
 *   npx tsx scripts/trim-crowded-matches.ts --apply    # write
 */
import { PrismaClient } from "@prisma/client";
import { countsAsFreeSingle, FREE_SINGLES_PER_MATCH } from "../src/lib/freeSingleCap";
import { lockFixtureForPublication, sameFixtureClauses } from "../src/lib/duplicatePublication";
import { comparePredictionsForDisplay } from "../src/lib/predictionOrdering";
import { isFavouredPassPrompt } from "../src/lib/duplicatePublication";

const db = new PrismaClient();
const APPLY = process.argv.includes("--apply");
const out = (section: string, data: unknown) => console.log(JSON.stringify({ section, ...(data as object) }));

const SELECT = {
  id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, homeTeam: true, awayTeam: true,
  leagueApiId: true, leagueName: true, marketType: true, market: true, pick: true, provenance: true, confidence: true,
  outcome: true, publishedAt: true, displayPin: true, displayDemoted: true, categories: { select: { category: true } },
  aiJob: { select: { prompt: true } },
} as const;

async function main() {
  const now = new Date();
  const rows = await db.prediction.findMany({ where: { status: "PUBLISHED", kickoff: { gt: now } }, select: SELECT });
  const byMatch = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!countsAsFreeSingle(r)) continue;
    const key = r.fixtureApiId != null ? `f${r.fixtureApiId}` : `t${r.homeTeamApiId}-${r.awayTeamApiId}-${r.kickoff?.toISOString()}`;
    (byMatch.get(key) ?? byMatch.set(key, []).get(key)!).push(r);
  }
  const crowded = [...byMatch.values()].filter((l) => l.length > FREE_SINGLES_PER_MATCH);
  out("plan", { mode: APPLY ? "apply" : "dry-run", upcomingMatches: byMatch.size, crowded: crowded.length });

  let archived = 0;
  for (const list of crowded) {
    const first = list[0];
    const label = `${first.homeTeam} v ${first.awayTeam}`;
    const decide = (l: typeof rows) => {
      // A big club's result pick (the favoured-result pass) is kept by the
      // owner's decision that such a match shows one beside its other pick.
      const favoured = (r: (typeof l)[number]) => isFavouredPassPrompt(r.aiJob?.prompt);
      const ranked = [...l].sort((a, b) => Number(favoured(b)) - Number(favoured(a)) || comparePredictionsForDisplay(a, b));
      return { keep: ranked.slice(0, FREE_SINGLES_PER_MATCH), drop: ranked.slice(FREE_SINGLES_PER_MATCH) };
    };
    const brief = (r: (typeof rows)[number]) => ({ id: r.id, pick: `${r.market}: ${r.pick}`, categories: r.categories.map((c) => c.category).join(","), pinned: r.displayPin, favouredResultPick: isFavouredPassPrompt(r.aiJob?.prompt) });
    if (!APPLY) {
      const { keep, drop } = decide(list);
      out("match", { match: label, kickoff: first.kickoff, keep: keep.map(brief), archive: drop.map(brief) });
      continue;
    }
    const done = await db.$transaction(async (tx) => {
      await lockFixtureForPublication(tx, first);
      // Re-read under the lock: only what is still published and still upcoming.
      const fresh = (await tx.prediction.findMany({ where: { status: "PUBLISHED", kickoff: { gt: new Date() }, OR: sameFixtureClauses({ ...first, id: "" }) }, select: SELECT })).filter(countsAsFreeSingle);
      if (fresh.length <= FREE_SINGLES_PER_MATCH) return { keep: fresh, drop: [] as typeof fresh };
      const plan = decide(fresh);
      await tx.prediction.updateMany({ where: { id: { in: plan.drop.map((r) => r.id) }, status: "PUBLISHED" }, data: { status: "ARCHIVED" } });
      await tx.jobRun.create({ data: { job: "trim-crowded-matches", summary: `Archived ${plan.drop.length} extra free pick(s) on ${label}`,
        detail: { kept: plan.keep.map((r) => r.id), archived: plan.drop.map((r) => r.id), rule: "at most two free picks per match" } } });
      return plan;
    });
    archived += done.drop.length;
    out("match", { match: label, kickoff: first.kickoff, kept: done.keep.map(brief), archived: done.drop.map(brief) });
  }
  out("done", { mode: APPLY ? "apply" : "dry-run", archived });
}

main().then(() => db.$disconnect()).catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
