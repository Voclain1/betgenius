/**
 * The admin review queue: every pick waiting for a human decision, sorted into
 * two piles so the reviewer's job is obvious.
 *
 *   READY      priced fairly, evidence complete: publish in one tap.
 *   ATTENTION  something is wrong the reviewer must see first: the price is
 *              too short to be worth tipping, there is no verified price, or
 *              the football evidence was incomplete when it was written.
 *
 * Replaces having to cross-check Predictions, Evidence review, Reassessment and
 * Market quality by hand. A pick never reaches READY with a blocking price.
 * Pure classification here; the database read is in loadReviewQueue.
 */
import { prisma } from "@/lib/prisma";
import { matchKey } from "@/lib/slug";
import type { FixtureOdds } from "@/lib/odds";
import { pricedOptions, priceVerdict, type PriceStatus } from "@/lib/marketPricePolicy";
import { isAdminDirected } from "@/lib/directedMarkets";
import { PAID_REVIEW_PROVENANCE } from "@/lib/paidOnly";

export type QueueRow = {
  id: string; marketType: string; selection: unknown; market: string; pick: string; confidence: number;
  homeTeam: string | null; awayTeam: string | null; leagueName: string | null; kickoff: Date | null;
  contextComplete: boolean; aiJobId: string | null; createdAt: Date;
  provenance?: string | null; marketConfirmation?: unknown;
  matchPreview?: string | null; reasoning?: string;
  /** The generation job prompt, to tell whether an administrator ordered this market. */
  jobPrompt?: string | null;
};

export type QueueItem = {
  id: string; home: string; away: string; fixture: string; league: string | null; kickoff: string | null; market: string; pick: string; confidence: number;
  price: { status: PriceStatus; label: string; median: number | null };
  /** Why this is not ready; empty when it is. */
  problems: string[];
  /** Real quoted alternatives at or above the useful floor (names only, highest price first). */
  betterOptions: string[];
  kickedOff: boolean;
  /** What the reviewer reads before clearing it. */
  matchPreview: string | null;
  reasoning: string;
  /** Paid near-miss hold: tier it would publish into + why it missed the gate. Null for ordinary picks. */
  paidReview: { tier: "VIP" | "PREMIUM"; reasons: string[]; metal: string | null; howSure: number | null; bookmakersAgree: number | null; bookmakerCount: number | null; fairPrice: number | null } | null;
};

export function classifyQueueRow(row: QueueRow, odds: FixtureOdds | null, now: Date = new Date()): QueueItem {
  const home = row.homeTeam ?? "Home";
  const away = row.awayTeam ?? "Away";
  const verdict = priceVerdict(odds, row.marketType, row.selection);
  const problems: string[] = [];
  // A hand-written pick (no model job) is the admin's own call: its price is
  // shown but never makes it "needs attention" on its own.
  const generated = row.aiJobId != null;
  // A market the administrator ordered with no price to check (a team total, say)
  // is their call. A KNOWN price under the floor still blocks, ordered or not.
  const directedUnpriced = isAdminDirected(row.jobPrompt) && verdict.status === "NO_PRICE";
  if (generated && verdict.blocksPublication && !directedUnpriced) problems.push(`Price too short or unverifiable: ${verdict.label}`);
  if (!row.contextComplete) problems.push("Written without enough football evidence");
  const kickedOff = !!row.kickoff && row.kickoff.getTime() <= now.getTime();
  const betterOptions = problems.length && odds
    ? pricedOptions(odds, home, away).filter((o) => o.median >= 1.2).slice(0, 4).map((o) => `${o.label} (${o.median.toFixed(2)})`)
    : [];
  return {
    id: row.id, home, away, fixture: `${home} v ${away}`, league: row.leagueName, kickoff: row.kickoff?.toISOString() ?? null,
    market: row.market, pick: row.pick, confidence: row.confidence,
    price: { status: verdict.status, label: verdict.label, median: verdict.median },
    problems, betterOptions, kickedOff, matchPreview: row.matchPreview ?? null, reasoning: row.reasoning ?? "",
    paidReview: paidReviewOf(row),
  };
}

/** The paid near-miss hold recorded on a row, if any. */
export function paidReviewOf(row: { provenance?: string | null; marketConfirmation?: unknown }): QueueItem["paidReview"] {
  if (row.provenance !== PAID_REVIEW_PROVENANCE) return null;
  const mc = (row.marketConfirmation ?? {}) as Record<string, unknown> & { reasons?: Array<{ detail?: unknown }> };
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
  return {
    tier: mc.tier === "PREMIUM" ? "PREMIUM" : "VIP",
    reasons: Array.isArray(mc.reasons) ? mc.reasons.map((r) => String(r?.detail ?? "")).filter(Boolean) : [],
    metal: typeof mc.metal === "string" ? mc.metal : null,
    howSure: num(mc.calibratedConfidence) ?? num(mc.modelProbability),
    bookmakersAgree: num(mc.marketProbability),
    bookmakerCount: num(mc.bookmakers),
    fairPrice: num(mc.fairOdds),
  };
}

/** Whether a generated row may not be published for its price (used by the bulk publish guard). */
export function publishPriceProblem(row: Pick<QueueRow, "marketType" | "selection" | "aiJobId" | "jobPrompt"> & { provenance?: string | null }, odds: FixtureOdds | null): string | null {
  if (row.aiJobId == null) return null;
  // A paid near-miss is in review precisely because it missed the gate; the
  // admin approving it into its tier is the decision, price included.
  if (row.provenance === PAID_REVIEW_PROVENANCE) return null;
  const v = priceVerdict(odds, row.marketType, row.selection);
  if (v.status === "NO_PRICE" && isAdminDirected(row.jobPrompt)) return null;
  return v.blocksPublication ? v.label : null;
}

/** Cached odds for a set of rows, keyed by row id. */
export async function oddsForRows(rows: Array<{ id: string; homeTeamApiId: number | null; awayTeamApiId: number | null; kickoff: Date | null }>): Promise<Map<string, FixtureOdds | null>> {
  const keyOf = new Map(rows.map((r) => [r.id, matchKey(r)] as const));
  const keys = [...new Set([...keyOf.values()].filter((k): k is string => !!k))];
  const cached = keys.length
    ? await prisma.fixtureOddsCache.findMany({ where: { matchKey: { in: keys } }, select: { matchKey: true, oddsJson: true } })
    : [];
  const byKey = new Map(cached.map((c) => [c.matchKey, (c.oddsJson as unknown as FixtureOdds | null) ?? null]));
  return new Map(rows.map((r) => [r.id, byKey.get(keyOf.get(r.id) ?? "") ?? null]));
}

export async function loadReviewQueue(now: Date = new Date()) {
  const rows = await prisma.prediction.findMany({
    where: { status: "PENDING_REVIEW", OR: [{ kickoff: null }, { kickoff: { gt: now } }] },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    take: 300,
    select: {
      id: true, marketType: true, selection: true, market: true, pick: true, confidence: true, homeTeam: true, awayTeam: true,
      leagueName: true, kickoff: true, contextComplete: true, aiJobId: true, createdAt: true, matchPreview: true, reasoning: true, aiJob: { select: { prompt: true } }, homeTeamApiId: true, awayTeamApiId: true,
      fixtureApiId: true, provenance: true, marketConfirmation: true, categories: { select: { category: true } },
    },
  });
  // A pick for a match that already shows its two free picks is not review
  // work: it goes to its own page (src/lib/fullMatches.ts), beside those picks.
  const { waitingOnFullMatches } = await import("@/lib/fullMatches"); // lazy: fullMatches imports this module
  const full = await waitingOnFullMatches(rows);
  const open = rows.filter((r) => !full.has(r.id));
  const odds = await oddsForRows(open);
  const items = open.map((r) => classifyQueueRow({ ...r, jobPrompt: r.aiJob?.prompt ?? null }, odds.get(r.id) ?? null, now));
  // Paid near-misses are their own pile, separate from other picks: approving
  // one publishes it into its paid tier only, never as a free pick.
  const paidReview = items.filter((i) => i.paidReview != null);
  const ordinary = items.filter((i) => i.paidReview == null);
  return { ready: ordinary.filter((i) => i.problems.length === 0), attention: ordinary.filter((i) => i.problems.length > 0), paidReview, waitingOnFullMatches: full.size };
}
