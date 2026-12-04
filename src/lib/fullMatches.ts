/**
 * Picks waiting on FULL matches (owner's rule, Dec 2026).
 *
 * A match already showing its two free picks (src/lib/freeSingleCap.ts) cannot
 * take another, so a new pick for it is not ordinary review work: it does not
 * sit in the review queue beside picks that genuinely need a decision. It gets
 * its own page, shown beside the picks already published on the match, with
 * two decisions:
 *   DISMISS  the waiting pick is archived: gone.
 *   REPLACE  one published pick is archived and the waiting one published in
 *            its place, in ONE transaction under the match lock, so the match
 *            never shows three picks and never loses one on a failure.
 * Combo bets and paid-only picks never land here: they do not take a free slot.
 */
import { prisma } from "@/lib/prisma";
import { countsAsFreeSingle, FREE_SINGLES_PER_MATCH } from "@/lib/freeSingleCap";
import { classifyQueueRow, oddsForRows, publishPriceProblem, type QueueItem } from "@/lib/reviewQueue";
import { applyReviewAction } from "@/lib/predictions";
import { DuplicateReviewRequired, duplicatePublishGuard, reviewFeaturedDuplicate } from "@/lib/duplicatePublication";

export const FULL_MATCH_REPLACEMENT_JOB = "full-match-replacement";

type Identity = { id: string; fixtureApiId: number | null; homeTeamApiId: number | null; awayTeamApiId: number | null; kickoff: Date | null };
type CapRow = Identity & { marketType: string; provenance: string | null; categories: { category: string }[] };

const teamsKey = (r: Identity) => r.homeTeamApiId != null && r.awayTeamApiId != null && r.kickoff ? `t${r.homeTeamApiId}-${r.awayTeamApiId}-${r.kickoff.toISOString()}` : null;
const keysOf = (r: Identity) => [r.fixtureApiId != null ? `f${r.fixtureApiId}` : null, teamsKey(r)].filter((k): k is string => !!k);

/** Same-match test used everywhere here: the provider id, or both team ids and the exact kickoff. Pure. */
export function sameMatch(a: Identity, b: Identity): boolean {
  const ka = keysOf(a);
  return keysOf(b).some((k) => ka.includes(k));
}

const PUBLISHED_SELECT = {
  id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, marketType: true, provenance: true,
  market: true, pick: true, selection: true, confidence: true, publishedAt: true, categories: { select: { category: true } },
} as const;

/** Published free singles on the matches of `rows`, read in one query. */
async function publishedFreeOn(rows: readonly Identity[]) {
  const fixtureIds = [...new Set(rows.map((r) => r.fixtureApiId).filter((x): x is number => x != null))];
  const teams = rows.filter((r) => r.homeTeamApiId != null && r.awayTeamApiId != null && r.kickoff)
    .map((r) => ({ homeTeamApiId: r.homeTeamApiId, awayTeamApiId: r.awayTeamApiId, kickoff: r.kickoff }));
  const or = [...(fixtureIds.length ? [{ fixtureApiId: { in: fixtureIds } }] : []), ...teams];
  if (!or.length) return [];
  const found = await prisma.prediction.findMany({ where: { status: "PUBLISHED", OR: or }, select: PUBLISHED_SELECT });
  return found.filter(countsAsFreeSingle);
}

/**
 * The ids of waiting rows that sit on a full match, with the published picks
 * on each. A waiting combo or paid pick is never "on a full match".
 */
export async function waitingOnFullMatches<T extends CapRow>(waiting: readonly T[]) {
  return fullMatchIndex(waiting, await publishedFreeOn(waiting.filter(countsAsFreeSingle)));
}

/** Pure: waiting row id -> the published free picks on its match, for rows on a full match. */
export function fullMatchIndex<P extends CapRow>(waiting: readonly CapRow[], published: readonly P[]): Map<string, P[]> {
  const free = published.filter(countsAsFreeSingle);
  const full = new Map<string, P[]>();
  for (const w of waiting) {
    if (!countsAsFreeSingle(w)) continue;
    const on = free.filter((p) => p.id !== w.id && sameMatch(p, w));
    if (on.length >= FREE_SINGLES_PER_MATCH) full.set(w.id, on);
  }
  return full;
}

export type PublishedOnMatch = { id: string; market: string; pick: string; categories: string[]; publishedAt: string | null; price: string };
export type FullMatchGroup = { key: string; fixture: string; league: string | null; kickoff: string | null; published: PublishedOnMatch[]; waiting: QueueItem[] };

const WAITING_SELECT = {
  id: true, marketType: true, selection: true, market: true, pick: true, confidence: true, homeTeam: true, awayTeam: true,
  leagueName: true, kickoff: true, contextComplete: true, aiJobId: true, createdAt: true, matchPreview: true, reasoning: true,
  aiJob: { select: { prompt: true } }, homeTeamApiId: true, awayTeamApiId: true, fixtureApiId: true, provenance: true,
  categories: { select: { category: true } },
} as const;

/** The full-match page: one group per match, its published picks beside the picks waiting on it. */
export async function loadFullMatchQueue(now: Date = new Date()): Promise<FullMatchGroup[]> {
  const rows = await prisma.prediction.findMany({
    where: { status: "PENDING_REVIEW", kickoff: { gt: now } },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }], take: 400, select: WAITING_SELECT,
  });
  const full = await waitingOnFullMatches(rows);
  const waiting = rows.filter((r) => full.has(r.id));
  const publishedRows = [...new Map([...full.values()].flat().map((p) => [p.id, p])).values()];
  const odds = await oddsForRows([...waiting, ...publishedRows]);
  const groups = new Map<string, FullMatchGroup>();
  for (const w of waiting) {
    const on = full.get(w.id)!;
    const key = keysOf(w)[0] ?? w.id;
    const group = groups.get(key) ?? groups.set(key, {
      key, fixture: `${w.homeTeam ?? "Home"} v ${w.awayTeam ?? "Away"}`, league: w.leagueName, kickoff: w.kickoff?.toISOString() ?? null,
      published: on.map((p) => {
        const item = classifyQueueRow({ ...p, homeTeam: w.homeTeam, awayTeam: w.awayTeam, leagueName: w.leagueName, contextComplete: true, aiJobId: null, createdAt: p.publishedAt ?? now }, odds.get(p.id) ?? null, now);
        return { id: p.id, market: p.market, pick: p.pick, categories: p.categories.map((c) => c.category), publishedAt: p.publishedAt?.toISOString() ?? null, price: item.price.label };
      }),
      waiting: [],
    }).get(key)!;
    group.waiting.push(classifyQueueRow({ ...w, jobPrompt: w.aiJob?.prompt ?? null }, odds.get(w.id) ?? null, now));
  }
  return [...groups.values()];
}

export class FullMatchError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

/** Dismiss: the waiting pick is archived, and it is gone. */
export async function dismissWaiting(id: string, actorId: string): Promise<void> {
  const row = await prisma.prediction.findUnique({ where: { id }, include: { categories: true } });
  if (!row || row.status !== "PENDING_REVIEW") throw new FullMatchError("This pick is no longer waiting.");
  await applyReviewAction(row, "ARCHIVE", actorId);
}

/**
 * Replace: publish the waiting pick `id` in place of the published pick
 * `replaceId` on the same match. One transaction: the published pick is
 * archived only if the new one publishes (price, fixture, duplicate checks
 * all pass); otherwise nothing changes.
 */
export async function replacePublished(id: string, replaceId: string, actorId: string): Promise<void> {
  const row = await prisma.prediction.findUnique({ where: { id }, include: { categories: true, aiJob: { select: { prompt: true } } } });
  if (!row || row.status !== "PENDING_REVIEW") throw new FullMatchError("This pick is no longer waiting.");
  const target = await prisma.prediction.findUnique({ where: { id: replaceId }, include: { categories: true } });
  if (!target || target.status !== "PUBLISHED" || !countsAsFreeSingle(target) || !sameMatch(row, target))
    throw new FullMatchError("The pick to replace is not one of this match's published free picks.");
  const odds = (await oddsForRows([row])).get(row.id) ?? null;
  const priceProblem = publishPriceProblem({ ...row, jobPrompt: row.aiJob?.prompt ?? null }, odds);
  if (priceProblem) throw new FullMatchError(`Not published: ${priceProblem}. Edit the pick to a market that pays, or dismiss it.`, 422);
  await applyReviewAction(row, "PUBLISH", actorId, async (tx, locked) => {
    // The pick left beside it may not repeat or contradict the new one; a
    // different market is the administrator's explicit decision here.
    const review = await reviewFeaturedDuplicate(tx, locked);
    if (review && review.relation !== "DISTINCT_MARKET") throw new DuplicateReviewRequired(review);
    await duplicatePublishGuard({ actorId, predictionId: id, decision: { reason: `Replaced a published pick on a full match (${replaceId})` } })(tx, locked);
  }, { replacing: replaceId });
}
