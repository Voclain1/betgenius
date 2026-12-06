/**
 * The favoured-result pass (owner's direction, 3 Dec 2026).
 *
 * WHY. On 2 Dec Real Madrid, Rangers, Liverpool and Manchester City all won,
 * and none of them had a match-winner, win-either-half, team-goals or draw-no-
 * bet pick: the other lanes had chosen goals markets or a double chance on
 * those fixtures. A fixture may carry several picks, so this pass adds one
 * result pick for every match involving a favoured club
 * (src/lib/marqueeClubs.ts: the fixed big clubs plus league leaders and
 * in-form sides), and leaves the other lanes exactly as they are.
 *
 * WHAT. One pick per fixture, from FAVOURED_MARKETS for the favoured side:
 * Match Winner, Draw No Bet, Win Either Half, or a team-goals line. The model
 * may not return anything else (enforced in src/lib/ai/generate.ts, asked once
 * more, then retried on a later run). It is filed as FEATURED beside any pick
 * the fixture already has.
 *
 * NEVER REJECTED, NEVER ARCHIVED. A clean pick is published
 * (favouredPublishVerdict); anything else stays PENDING_REVIEW for an
 * administrator, with the reasons on the run report. A fixture whose call
 * failed (evidence not yet cached, a wording check) is retried on a later run
 * until an hour before kickoff.
 *
 * BUDGET. No API-Football calls: evidence and odds come from the caches the
 * early lane and enrichment already fill (withNoFootballApiCalls around the
 * whole pass). Model spend is its own: FAVOURED_PASS_RUN_LIMIT fixture per run,
 * FAVOURED_PASS_DAILY_SPEND model jobs per Lagos day. Its own lease, so it can
 * never hold up ordinary, VIP/Premium, European or early generation.
 * FAVOURED_PASS_MODE=off disables it.
 */
import { countsAsFreeSingle, FREE_SINGLES_PER_MATCH, isFreeSingleCapError } from "@/lib/freeSingleCap";
import { lagosDateKey } from "@/lib/lagosDate";
import { isFavouredTeam, FAVOURED_MIN_CONFIDENCE } from "@/lib/marqueeClubs";
import { sameDirectedMarket, type DirectedMarket } from "@/lib/directedMarkets";
import { isPaidOnlyProvenance } from "@/lib/paidOnly";
import type { AutoOddsFailure } from "@/lib/autoOddsFloor";

export const FAVOURED_RESULT_INTENT = "FAVOURED_RESULT" as const;
export const FAVOURED_PASS_RUN_LIMIT = 1;
export const FAVOURED_PASS_DAILY_SPEND = 30;
/** Earliest and latest kickoff the pass works on: from 2 hours to the early lane's five-day horizon. */
export const FAVOURED_PASS_MIN_LEAD_MS = 2 * 3_600_000;
export const FAVOURED_PASS_MAX_LEAD_MS = 120 * 3_600_000;
/** Automatic publication needs at least this long before kickoff. */
export const FAVOURED_PUBLISH_MIN_LEAD_MS = 60 * 60_000;
export const FAVOURED_PASS_BACKOFF_PREFIX = "favoured-pass-retry:";
export const FAVOURED_PASS_RETRY_MS = 3 * 3_600_000;
/** Win Either Half publishes automatically only when the side's 1X2 price shows it is backed but not a formality. */
export const WEH_MIN_SIDE_PRICE = 1.3;
export const WEH_MAX_SIDE_PRICE = 2.4;

export function favouredPassMode(env: Record<string, string | undefined> = process.env): "on" | "off" {
  return (env.FAVOURED_PASS_MODE ?? "").trim().toLowerCase() === "off" ? "off" : "on";
}

type Side = "HOME" | "AWAY";
const other = (s: Side): Side => (s === "HOME" ? "AWAY" : "HOME");

/** The markets the pass may choose from, for each favoured side. */
export function favouredMarkets(sides: readonly Side[]): DirectedMarket[] {
  return sides.flatMap((s): DirectedMarket[] => [
    { marketType: "MATCH_WINNER", selection: { value: s } },
    { marketType: "DRAW_NO_BET", selection: { value: s } },
    { marketType: "WIN_EITHER_HALF", selection: { value: s } },
    { marketType: "TEAM_TOTAL", selection: { side: s, line: 1.5, direction: "OVER" } },
    { marketType: "TEAM_TOTAL", selection: { side: s, line: 0.5, direction: "OVER" } },
    { marketType: "TEAM_TOTAL", selection: { side: other(s), line: 1.5, direction: "UNDER" } },
    { marketType: "TEAM_TOTAL", selection: { side: other(s), line: 0.5, direction: "UNDER" } },
  ]);
}

export const isFavouredMarket = (allowed: readonly DirectedMarket[], d: { marketType: string; selection: unknown }) => allowed.some((m) => sameDirectedMarket(d, m));

/**
 * Which side(s) the pass backs. One favoured club: that side. Both (Barcelona
 * v Atlético): the side the cached market makes favourite, or both when there
 * is no price, so the model chooses.
 */
export function favouredSides(homeId: number, awayId: number, marketFavourite: Side | null = null): Side[] {
  const h = isFavouredTeam(homeId), a = isFavouredTeam(awayId);
  if (h && a) return marketFavourite ? [marketFavourite] : ["HOME", "AWAY"];
  return h ? ["HOME"] : a ? ["AWAY"] : [];
}

export type FavouredLedgerRow = {
  matchKey: string; fixtureApiId: number | null; leagueApiId: number | null; leagueName: string | null;
  homeTeam: string; awayTeam: string; kickoff: Date; round: string | null;
};
export type FavouredFixtureRow = {
  fixtureApiId: number | null; homeTeamApiId: number | null; awayTeamApiId: number | null; kickoff: Date | null;
  status: string; provenance: string | null; marketType: string; selection: unknown; fromPass: boolean;
  /** Feed tags; absent in older callers, then the row counts as a free single. */
  categories?: string[];
};
export type FavouredAttempt = { fixtureApiId: number | null; createdAt: Date };
export type FavouredTarget = {
  matchKey: string; fixtureApiId: number; leagueApiId: number; leagueName: string; homeTeam: string; awayTeam: string;
  homeTeamApiId: number; awayTeamApiId: number; kickoff: Date; round: string | null; sides: Side[];
};
export type FavouredSkipReason = "OUTSIDE_WINDOW" | "NOT_FAVOURED" | "HAS_RESULT_PICK" | "MATCH_FULL" | "MATCH_COVERED" | "BACKING_OFF" | "NO_COMPETITION" | "NO_TEAM_IDS";
export type FavouredPlan = { targets: FavouredTarget[]; considered: number; skipped: Partial<Record<FavouredSkipReason, number>>; spentToday: number; stoodDown: string | null };

const LIVE = new Set(["DRAFT", "PENDING_REVIEW", "APPROVED", "PUBLISHED"]);

/** Which fixtures this run works on. Pure. */
export function planFavouredTargets(input: {
  ledger: readonly FavouredLedgerRow[];
  rows: readonly FavouredFixtureRow[];
  attempts: readonly FavouredAttempt[];
  backingOff?: ReadonlySet<number>;
  marketFavourite?: ReadonlyMap<string, Side | null>;
  now: Date;
  limit: number;
}): FavouredPlan {
  const { now } = input;
  const skipped: FavouredPlan["skipped"] = {};
  const skip = (r: FavouredSkipReason) => (skipped[r] = (skipped[r] ?? 0) + 1);
  const spentToday = input.attempts.filter((a) => lagosDateKey(a.createdAt) === lagosDateKey(now)).length;
  const base = { considered: input.ledger.length, skipped, spentToday };
  if (spentToday >= FAVOURED_PASS_DAILY_SPEND) return { ...base, targets: [], stoodDown: `daily favoured-pass spend reached (${spentToday}/${FAVOURED_PASS_DAILY_SPEND})` };
  const seen = new Set<string>();
  const eligible: FavouredTarget[] = [];
  for (const l of input.ledger) {
    if (seen.has(l.matchKey)) continue;
    seen.add(l.matchKey);
    const lead = l.kickoff.getTime() - now.getTime();
    if (lead < FAVOURED_PASS_MIN_LEAD_MS || lead > FAVOURED_PASS_MAX_LEAD_MS) { skip("OUTSIDE_WINDOW"); continue; }
    const [homeId, awayId] = l.matchKey.split("-").map(Number);
    if (!Number.isFinite(homeId) || !Number.isFinite(awayId) || l.fixtureApiId == null) { skip("NO_TEAM_IDS"); continue; }
    const sides = favouredSides(homeId, awayId, input.marketFavourite?.get(l.matchKey) ?? null);
    if (!sides.length) { skip("NOT_FAVOURED"); continue; }
    if (l.leagueApiId == null || !l.leagueName) { skip("NO_COMPETITION"); continue; }
    const allowed = favouredMarkets(sides);
    const onFixture = input.rows.filter((r) => LIVE.has(r.status) && !isPaidOnlyProvenance(r.provenance)
      && (r.fixtureApiId === l.fixtureApiId || (r.homeTeamApiId === homeId && r.awayTeamApiId === awayId && r.kickoff?.getTime() === l.kickoff.getTime())));
    // Done when this pass already wrote a live pick here, or any lane already has one of these markets.
    if (onFixture.some((r) => r.fromPass || isFavouredMarket(allowed, r))) { skip("HAS_RESULT_PICK"); continue; }
    // The match already shows its two free picks (src/lib/freeSingleCap.ts): no model call to make a third.
    if (onFixture.filter((r) => r.status === "PUBLISHED" && countsAsFreeSingle({ ...r, categories: r.categories ?? [] })).length >= FREE_SINGLES_PER_MATCH) { skip("MATCH_FULL"); continue; }
    // Model spend (Dec 2026): this extra lane only works on matches nothing else
    // has covered. Any free pick on the match, published or waiting for review,
    // means the match already has its pick; no model call for a second.
    if (onFixture.some((r) => countsAsFreeSingle({ ...r, categories: r.categories ?? [] }))) { skip("MATCH_COVERED"); continue; }
    if (input.backingOff?.has(l.fixtureApiId)) { skip("BACKING_OFF"); continue; }
    eligible.push({ matchKey: l.matchKey, fixtureApiId: l.fixtureApiId, leagueApiId: l.leagueApiId, leagueName: l.leagueName, homeTeam: l.homeTeam, awayTeam: l.awayTeam,
      homeTeamApiId: homeId, awayTeamApiId: awayId, kickoff: l.kickoff, round: l.round, sides });
  }
  eligible.sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime() || a.matchKey.localeCompare(b.matchKey));
  return { ...base, targets: eligible.slice(0, Math.min(input.limit, FAVOURED_PASS_DAILY_SPEND - spentToday)), stoodDown: null };
}

export type FavouredPublishBlock =
  | "NOT_FAVOURED_PASS" | "NOT_PENDING_REVIEW" | "REWRITTEN" | "NOT_A_FAVOURED_MARKET" | "BELOW_CONFIDENCE" | "NO_MATCH_CONTEXT"
  | "PRICE_CHECK_FAILED" | "NO_VERIFIED_PRICE" | "TOO_CLOSE_TO_KICKOFF" | "SAME_OR_CONFLICTING_PICK_ON_FIXTURE" | "PAID_ONLY" | "MATCH_FULL";

/**
 * May this pick be published with no reviewer? Pure. Blocked picks are held
 * PENDING_REVIEW, never archived.
 */
export function favouredPublishVerdict(row: {
  intent: string | null; status: string; rewriteCount: number; marketType: string; selection: unknown; provenance: string | null;
  confidence: number; contextComplete: boolean; kickoff: Date | null;
}, fixture: { allowed: readonly DirectedMarket[]; priceFailure: AutoOddsFailure | null; verifiedPrice: boolean; sideWinPrice: number | null; clashes: number }, now: Date): { publish: boolean; blocks: FavouredPublishBlock[] } {
  const blocks: FavouredPublishBlock[] = [];
  if (row.intent !== FAVOURED_RESULT_INTENT) blocks.push("NOT_FAVOURED_PASS");
  if (row.status !== "PENDING_REVIEW") blocks.push("NOT_PENDING_REVIEW");
  if (row.rewriteCount > 0) blocks.push("REWRITTEN");
  if (isPaidOnlyProvenance(row.provenance)) blocks.push("PAID_ONLY");
  if (!isFavouredMarket(fixture.allowed, row)) blocks.push("NOT_A_FAVOURED_MARKET");
  if (row.confidence < FAVOURED_MIN_CONFIDENCE) blocks.push("BELOW_CONFIDENCE");
  if (!row.contextComplete) blocks.push("NO_MATCH_CONTEXT");
  if (fixture.priceFailure) blocks.push("PRICE_CHECK_FAILED");
  else if (row.marketType === "WIN_EITHER_HALF") {
    // No direct quote is cached: published only when the side's own 1X2 price shows it backed but not a formality.
    const p = fixture.sideWinPrice;
    if (p == null || p < WEH_MIN_SIDE_PRICE || p > WEH_MAX_SIDE_PRICE) blocks.push("NO_VERIFIED_PRICE");
  } else if (!fixture.verifiedPrice) blocks.push("NO_VERIFIED_PRICE");
  if (!row.kickoff || row.kickoff.getTime() - now.getTime() < FAVOURED_PUBLISH_MIN_LEAD_MS) blocks.push("TOO_CLOSE_TO_KICKOFF");
  if (fixture.clashes > 0) blocks.push("SAME_OR_CONFLICTING_PICK_ON_FIXTURE");
  return { publish: blocks.length === 0, blocks };
}

/** The pass's fields of a stored AIJob prompt, or null for any other job. */
export function readFavouredAttempt(prompt: string, createdAt: Date): FavouredAttempt | null {
  try {
    const p = JSON.parse(prompt);
    if (p?.intent !== FAVOURED_RESULT_INTENT) return null;
    return { fixtureApiId: typeof p.fixtureApiId === "number" ? p.fixtureApiId : null, createdAt };
  } catch { return null; }
}

// ── Database side ────────────────────────────────────────────────────────────

const H = 3_600_000;

export async function loadFavouredAttempts(now: Date): Promise<{ attempts: FavouredAttempt[]; jobIds: Set<string> }> {
  const { prisma } = await import("@/lib/prisma");
  const jobs = await prisma.aIJob.findMany({
    where: { createdAt: { gte: new Date(now.getTime() - 6 * 24 * H) }, prompt: { contains: `"intent":"${FAVOURED_RESULT_INTENT}"` } },
    select: { id: true, prompt: true, createdAt: true },
  });
  const attempts: FavouredAttempt[] = [];
  const jobIds = new Set<string>();
  for (const j of jobs) {
    const a = readFavouredAttempt(j.prompt, j.createdAt);
    if (a) { attempts.push(a); jobIds.add(j.id); }
  }
  return { attempts, jobIds };
}

export async function selectFavouredTargets(now: Date = new Date(), limit = FAVOURED_PASS_RUN_LIMIT): Promise<FavouredPlan> {
  const { prisma } = await import("@/lib/prisma");
  const { loadFavouredTeams } = await import("@/lib/favouredClubsLoader");
  const { devigProbability } = await import("@/lib/marketConfirmed");
  await loadFavouredTeams();
  const from = new Date(now.getTime() + FAVOURED_PASS_MIN_LEAD_MS), until = new Date(now.getTime() + FAVOURED_PASS_MAX_LEAD_MS);
  const [ledger, rows, { attempts, jobIds }, backoffs] = await Promise.all([
    prisma.generationAttempt.findMany({
      where: { kickoff: { gte: from, lte: until }, fixtureApiId: { not: null } },
      select: { matchKey: true, fixtureApiId: true, leagueApiId: true, leagueName: true, homeTeam: true, awayTeam: true, kickoff: true, round: true },
    }),
    prisma.prediction.findMany({
      where: { kickoff: { gte: from, lte: until }, status: { not: "ARCHIVED" } },
      select: { fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, status: true, provenance: true, marketType: true, selection: true, aiJobId: true, categories: { select: { category: true } } },
    }),
    loadFavouredAttempts(now),
    prisma.appLock.findMany({ where: { key: { startsWith: FAVOURED_PASS_BACKOFF_PREFIX }, expiresAt: { gt: now } }, select: { key: true } }),
  ]);
  const usable = ledger.filter((l): l is typeof l & { kickoff: Date; homeTeam: string; awayTeam: string } => !!l.kickoff && !!l.homeTeam && !!l.awayTeam);
  // Both sides favoured: the cached market's favourite decides (no provider call).
  const both = usable.filter((l) => { const [h, a] = l.matchKey.split("-").map(Number); return isFavouredTeam(h) && isFavouredTeam(a); });
  const quotes = both.length ? await prisma.fixtureOddsCache.findMany({ where: { matchKey: { in: both.map((l) => l.matchKey) } }, select: { matchKey: true, oddsJson: true } }) : [];
  const marketFavourite = new Map<string, Side | null>();
  for (const q of quotes) {
    const h = devigProbability(q.oddsJson as never, "Match Winner", "Home")?.probability, a = devigProbability(q.oddsJson as never, "Match Winner", "Away")?.probability;
    marketFavourite.set(q.matchKey, h != null && a != null && Math.abs(h - a) >= 0.1 ? (h > a ? "HOME" : "AWAY") : null);
  }
  return planFavouredTargets({
    ledger: usable.map((l) => ({ ...l, round: l.round ?? null })),
    rows: rows.map((r) => ({ ...r, categories: r.categories.map((c) => c.category), fromPass: !!r.aiJobId && jobIds.has(r.aiJobId) })),
    attempts,
    backingOff: new Set(backoffs.map((b) => Number(b.key.slice(FAVOURED_PASS_BACKOFF_PREFIX.length))).filter(Number.isFinite)),
    marketFavourite, now, limit,
  });
}

export async function backOffFavouredFixture(fixtureApiId: number, now: Date = new Date()): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  const key = `${FAVOURED_PASS_BACKOFF_PREFIX}${fixtureApiId}`;
  const expiresAt = new Date(now.getTime() + FAVOURED_PASS_RETRY_MS);
  await prisma.appLock.upsert({ where: { key }, create: { key, holder: "favoured-pass", acquiredAt: now, expiresAt }, update: { acquiredAt: now, expiresAt } })
    .catch((error) => console.error("[favoured-pass] could not record retry backoff", error));
}

/**
 * Publish a pick that clears favouredPublishVerdict, re-checked against the row
 * as stored, the fixture's other picks and the cached price. Otherwise it is
 * held for review. Never archived.
 */
export async function settleFavouredDraft(predictionId: string, actorId: string, allowed: readonly DirectedMarket[], now: Date = new Date()): Promise<{ outcome: "published" | "held"; blocks: FavouredPublishBlock[] }> {
  const { prisma } = await import("@/lib/prisma");
  const { matchKey } = await import("@/lib/slug");
  const { applyReviewAction, KickoffPassedError } = await import("@/lib/predictions");
  const { automaticOddsFailure } = await import("@/lib/autoOddsFloor");
  const { findSelection, toBookmakerSelection } = await import("@/lib/odds");
  const { devigProbability } = await import("@/lib/marketConfirmed");
  const { classifyDuplicate, lockFixtureForPublication, sameFixtureClauses } = await import("@/lib/duplicatePublication");
  const row = await prisma.prediction.findUnique({ where: { id: predictionId }, include: { categories: true, aiJob: { select: { prompt: true } } } });
  if (!row) return { outcome: "held", blocks: ["NOT_FAVOURED_PASS"] };
  let intent: string | null = null;
  try { intent = JSON.parse(row.aiJob?.prompt ?? "{}")?.intent ?? null; } catch { /* fails closed */ }
  const key = matchKey(row);
  const quote = key ? await prisma.fixtureOddsCache.findUnique({ where: { matchKey: key }, select: { oddsJson: true } }) : null;
  const odds = (quote?.oddsJson as never) ?? null;
  const sideValue = (row.selection as { value?: string; side?: string } | null)?.value ?? (row.selection as { side?: string } | null)?.side;
  const sideWinPrice = odds && (sideValue === "HOME" || sideValue === "AWAY") ? findSelection(odds, "Match Winner", sideValue === "HOME" ? "Home" : "Away")?.median ?? null : null;
  const verified = (() => {
    if (!odds) return false;
    if (row.marketType === "DRAW_NO_BET") return !!devigProbability(odds, "Match Winner", "Home") && !!devigProbability(odds, "Match Winner", "Away");
    const mapped = toBookmakerSelection(row.marketType, row.selection);
    const median = mapped ? findSelection(odds, mapped.market, mapped.value)?.median : null;
    return typeof median === "number" && Number.isFinite(median);
  })();
  const others = await prisma.prediction.findMany({
    where: { id: { not: row.id }, status: "PUBLISHED", OR: sameFixtureClauses(row) },
    select: { marketType: true, selection: true },
  });
  const clashes = others.filter((o) => classifyDuplicate(o, row) !== "DISTINCT_MARKET").length;
  const verdict = favouredPublishVerdict({ ...row, intent },
    { allowed, priceFailure: automaticOddsFailure(odds, row.marketType, row.selection), verifiedPrice: verified, sideWinPrice, clashes }, now);
  if (!verdict.publish) return { outcome: "held", blocks: verdict.blocks };
  try {
    // A second FEATURED pick on the fixture is allowed here by the owner's
    // decision when it is a different market; the guard re-checks that inside
    // the publish transaction and holds the pick otherwise.
    await applyReviewAction(row, "PUBLISH", actorId, async (tx, locked) => {
      await lockFixtureForPublication(tx, locked);
      const now2 = await tx.prediction.findMany({ where: { id: { not: locked.id }, status: "PUBLISHED", OR: sameFixtureClauses(locked) }, select: { marketType: true, selection: true } });
      if (now2.some((o) => classifyDuplicate(o, locked) !== "DISTINCT_MARKET")) throw new Error("FAVOURED_CLASH");
    });
    return { outcome: "published", blocks: [] };
  } catch (error) {
    if (error instanceof KickoffPassedError) return { outcome: "held", blocks: ["TOO_CLOSE_TO_KICKOFF"] };
    if ((error as Error)?.message === "FAVOURED_CLASH") return { outcome: "held", blocks: ["SAME_OR_CONFLICTING_PICK_ON_FIXTURE"] };
    if (isFreeSingleCapError(error)) return { outcome: "held", blocks: ["MATCH_FULL"] };
    throw error;
  }
}
