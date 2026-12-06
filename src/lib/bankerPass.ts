/**
 * The Banker pass: the regular engine's work on fixtures the early lane
 * covered first (owner decision, 30 Nov 2026).
 *
 * WHY. Since the five-day early horizon (#237) the early lane covers almost
 * every fixture 2-5 days ahead, from cache-only evidence, and the regular
 * generator skips any fixture that already has a row. Banker takes published
 * picks at 75+ confidence, and early-lane picks outside the top leagues reach
 * 75 about 1% of the time against 6% for regular picks with fresh evidence
 * (scripts/diagnose-banker.ts). Banker fell from ~7 a day to 0-5. The H2H
 * pre-fetch alone did not change that (29 Nov check).
 *
 * WHAT. Inside the regular window (2-48h), for a fixture whose ONLY ordinary
 * rows came from the early lane, the regular engine makes its own assessment
 * with FRESH evidence on the Banker route and returns its own best pick (the
 * owner chose this over re-assessing the early selection). A draft at the
 * Banker floor (75) is published to Banker only: never FEATURED, so the
 * homepage and the one-FEATURED-single-per-fixture rule are untouched, and the
 * early pick is never modified. A draft below the floor is archived (it was
 * never public). The pass runs when an ordinary run finds nothing to generate,
 * so the regular engine is not idle while the early lane holds the slate.
 *
 * BOUNDS. One fixture per run; BANKER_PASS_PER_KICKOFF_DAY attempts per kickoff
 * day and BANKER_PASS_DAILY_SPEND model calls per Lagos day; only fixtures whose
 * cached market already shows a side at BANKER_PASS_MIN_MARKET or more (so a
 * 75+ pick is plausible); one attempt per fixture; the usual API headroom.
 * BANKER_PASS_MODE=off disables it.
 */
import { countsAsFreeSingle, FREE_SINGLES_PER_MATCH, isFreeSingleCapError } from "@/lib/freeSingleCap";
import { lagosDateKey } from "@/lib/lagosDate";
import { BANKER_MAX_PICKS } from "@/lib/geniusCuration";
import { leaguePriorityRank } from "@/lib/leagues";
import { matchKey } from "@/lib/slug";
import { isPaidOnlyProvenance } from "@/lib/paidOnly";
import { SAME_GAME_DOUBLE } from "@/lib/comboLegs";
import type { AutoOddsFailure } from "@/lib/autoOddsFloor";

export const BANKER_PASS_INTENT = "BANKER_PASS" as const;
export const BANKER_PASS_FLOOR = 75;
export const BANKER_PASS_MIN_MARKET = 70;
export const BANKER_PASS_PER_KICKOFF_DAY = 15;
export const BANKER_PASS_DAILY_SPEND = 20;
export const BANKER_PASS_RUN_LIMIT = 1;
export const BANKER_PASS_MIN_LEAD_MS = 60 * 60_000;
export const BANKER_PASS_BACKOFF_LOCK_PREFIX = "banker-pass-retry:";
export const BANKER_PASS_RETRY_BACKOFF_MS = 6 * 3_600_000;
/** Provenance written by generate.ts for the Banker route (BANKER_INTENT_PROVENANCE). */
export const BANKER_GENERATED = "BANKER_GENERATED";

export function bankerPassMode(env: Record<string, string | undefined> = process.env): "on" | "off" {
  return (env.BANKER_PASS_MODE ?? "").trim().toLowerCase() === "off" ? "off" : "on";
}

export type BankerLedgerRow = {
  matchKey: string; fixtureApiId: number | null; leagueApiId: number | null; leagueName: string | null;
  homeTeam: string; awayTeam: string; kickoff: Date; round: string | null; status: string;
};
export type BankerFixtureRow = {
  fixtureApiId: number | null; homeTeamApiId: number | null; awayTeamApiId: number | null; kickoff: Date | null;
  status: string; provenance: string | null; marketType: string; categories: string[];
  /** Written by the early lane (AIJob intent EARLY_FREE). */
  earlyLane: boolean;
};
export type BankerAttempt = { fixtureApiId: number | null; kickoff: Date | null; createdAt: Date };
export type BankerTarget = {
  matchKey: string; fixtureApiId: number; leagueApiId: number; leagueName: string; homeTeam: string; awayTeam: string;
  homeTeamApiId: number; awayTeamApiId: number; kickoff: Date; round: string | null; marketSignal: number;
};
export type BankerSkipReason =
  | "MATCH_FULL"
  | "MATCH_COVERED" // a free pick is already on the site for this match (model spend, Dec 2026)
  | "OUTSIDE_WINDOW" | "NOT_YET_GENERATED" | "HAS_REGULAR_ASSESSMENT" | "HAS_BANKER_PICK"
  | "ALREADY_ATTEMPTED" | "BACKING_OFF" | "NO_MARKET_SIGNAL" | "MARKET_BELOW_SIGNAL" | "NO_COMPETITION" | "KICKOFF_DAY_FULL";
export type BankerPlan = {
  targets: BankerTarget[]; considered: number; skipped: Partial<Record<BankerSkipReason, number>>;
  spentToday: number; stoodDown: string | null;
};

const LIVE = new Set(["DRAFT", "PENDING_REVIEW", "APPROVED", "PUBLISHED"]);
const H = 3_600_000;

/** The regular window: same-day fixtures from 2h, otherwise 12-48h (as ordinary generation). */
export function inBankerWindow(kickoff: Date, now: Date): boolean {
  const k = kickoff.getTime();
  if (Number.isNaN(k) || k < now.getTime() + 2 * H || k > now.getTime() + 48 * H) return false;
  return lagosDateKey(kickoff) === lagosDateKey(now) || k >= now.getTime() + 12 * H;
}

/** Which early-covered fixtures this run may assess for Banker. Pure. */
export function planBankerTargets(input: {
  ledger: readonly BankerLedgerRow[];
  rows: readonly BankerFixtureRow[];
  attempts: readonly BankerAttempt[];
  /** fixtureApiId -> the cached market's strongest side (lopsidednessSignal), null when unpriced. */
  marketSignal: ReadonlyMap<number, number | null>;
  backingOff?: ReadonlySet<number>;
  now: Date;
  limit: number;
}): BankerPlan {
  const { now } = input;
  const today = lagosDateKey(now);
  const skipped: BankerPlan["skipped"] = {};
  const skip = (r: BankerSkipReason) => (skipped[r] = (skipped[r] ?? 0) + 1);
  const spentToday = input.attempts.filter((a) => lagosDateKey(a.createdAt) === today).length;
  const base = { considered: input.ledger.length, skipped, spentToday };
  if (spentToday >= BANKER_PASS_DAILY_SPEND) return { ...base, targets: [], stoodDown: `daily Banker pass spend reached (${spentToday}/${BANKER_PASS_DAILY_SPEND})` };

  const attempted = new Set<number>();
  const perDay: Record<string, number> = {};
  for (const a of input.attempts) {
    if (a.fixtureApiId != null) attempted.add(a.fixtureApiId);
    if (a.kickoff) perDay[lagosDateKey(a.kickoff)] = (perDay[lagosDateKey(a.kickoff)] ?? 0) + 1;
  }
  const byFixture = new Map<string, BankerFixtureRow[]>();
  for (const r of input.rows) {
    if (!LIVE.has(r.status) || isPaidOnlyProvenance(r.provenance)) continue;
    for (const k of [r.fixtureApiId != null ? `f${r.fixtureApiId}` : null, matchKey(r)].filter((x): x is string => !!x))
      (byFixture.get(k) ?? byFixture.set(k, []).get(k)!).push(r);
  }
  const eligible: BankerTarget[] = [];
  for (const l of input.ledger) {
    if (!inBankerWindow(l.kickoff, now)) { skip("OUTSIDE_WINDOW"); continue; }
    const rows = [...new Set([...(l.fixtureApiId != null ? byFixture.get(`f${l.fixtureApiId}`) ?? [] : []), ...(byFixture.get(l.matchKey) ?? [])])];
    const hiddenLeg = (r: BankerFixtureRow) => r.categories.includes(SAME_GAME_DOUBLE) && r.marketType !== SAME_GAME_DOUBLE;
    const ordinary = rows.filter((r) => r.provenance !== "GOALS_GENERATED" && r.provenance !== BANKER_GENERATED && !hiddenLeg(r));
    if (l.status !== "SUCCEEDED" || l.fixtureApiId == null || ordinary.length === 0) { skip("NOT_YET_GENERATED"); continue; }
    // Only fixtures the early lane alone assessed: a regular row already had fresh evidence.
    if (ordinary.some((r) => !r.earlyLane)) { skip("HAS_REGULAR_ASSESSMENT"); continue; }
    if (rows.some((r) => r.categories.includes("BANKER") || r.provenance === BANKER_GENERATED)) { skip("HAS_BANKER_PICK"); continue; }
    // The match already shows its two free picks (src/lib/freeSingleCap.ts): no model call to make a third.
    if (rows.filter((r) => r.status === "PUBLISHED" && countsAsFreeSingle(r)).length >= FREE_SINGLES_PER_MATCH) { skip("MATCH_FULL"); continue; }
    // Model spend (Dec 2026): a second assessment is only worth a call while the
    // match shows nothing on the site. Once the early pick (or any free pick) is
    // published, the match is covered. Its own unpublished early pick does not count.
    if (rows.some((r) => r.status === "PUBLISHED" && countsAsFreeSingle(r))) { skip("MATCH_COVERED"); continue; }
    if (attempted.has(l.fixtureApiId)) { skip("ALREADY_ATTEMPTED"); continue; }
    if (input.backingOff?.has(l.fixtureApiId)) { skip("BACKING_OFF"); continue; }
    if (l.leagueApiId == null || !l.leagueName) { skip("NO_COMPETITION"); continue; }
    const signal = input.marketSignal.get(l.fixtureApiId);
    if (signal == null) { skip("NO_MARKET_SIGNAL"); continue; }
    if (signal < BANKER_PASS_MIN_MARKET) { skip("MARKET_BELOW_SIGNAL"); continue; }
    const [homeId, awayId] = l.matchKey.split("-").map(Number);
    if (!Number.isFinite(homeId) || !Number.isFinite(awayId)) { skip("NOT_YET_GENERATED"); continue; }
    eligible.push({ matchKey: l.matchKey, fixtureApiId: l.fixtureApiId, leagueApiId: l.leagueApiId, leagueName: l.leagueName,
      homeTeam: l.homeTeam, awayTeam: l.awayTeam, homeTeamApiId: homeId, awayTeamApiId: awayId, kickoff: l.kickoff, round: l.round, marketSignal: signal });
  }
  // Soonest kickoff day first, then the strongest market, then competition priority.
  eligible.sort((a, b) => lagosDateKey(a.kickoff).localeCompare(lagosDateKey(b.kickoff)) || b.marketSignal - a.marketSignal
    || leaguePriorityRank(a.leagueApiId) - leaguePriorityRank(b.leagueApiId) || a.kickoff.getTime() - b.kickoff.getTime() || a.matchKey.localeCompare(b.matchKey));
  const budget = Math.min(input.limit, BANKER_PASS_DAILY_SPEND - spentToday);
  const targets: BankerTarget[] = [];
  for (const t of eligible) {
    const day = lagosDateKey(t.kickoff);
    if ((perDay[day] ?? 0) >= BANKER_PASS_PER_KICKOFF_DAY) { skip("KICKOFF_DAY_FULL"); continue; }
    if (targets.length >= budget) break;
    perDay[day] = (perDay[day] ?? 0) + 1;
    targets.push(t);
  }
  return { ...base, targets, stoodDown: null };
}

/** The Banker-pass fields of a stored AIJob prompt, or null for any other job. */
export function readBankerAttempt(prompt: string, createdAt: Date): BankerAttempt | null {
  try {
    const p = JSON.parse(prompt);
    if (p?.intent !== BANKER_PASS_INTENT) return null;
    const kickoff = p.kickoff ? new Date(p.kickoff) : null;
    return { fixtureApiId: typeof p.fixtureApiId === "number" ? p.fixtureApiId : null, kickoff: kickoff && !Number.isNaN(kickoff.getTime()) ? kickoff : null, createdAt };
  } catch { return null; }
}

export type BankerPublishBlock =
  | "NOT_BANKER_PASS" | "NOT_PENDING_REVIEW" | "REWRITTEN" | "COMBO" | "NOT_BANKER_ONLY" | "BELOW_FLOOR"
  | "NO_MATCH_CONTEXT" | "PRICE_CHECK_FAILED" | "TOO_CLOSE_TO_KICKOFF" | "ANOTHER_BANKER_ON_FIXTURE" | "PAID_ONLY" | "BANKER_DAY_FULL" | "NO_VERIFIED_PRICE" | "MATCH_FULL";

/** Banker's daily size (geniusCuration.ts BANKER_MAX_PICKS); the pass never publishes past it. */
export const BANKER_DAY_MAX = BANKER_MAX_PICKS;

/**
 * May this Banker-pass draft be published with no reviewer? Pure. A draft that
 * fails stays PENDING_REVIEW for an admin when it is at the floor, and is
 * archived below it (the caller decides; see runBankerPass).
 */
export function bankerAutoPublishVerdict(row: {
  provenance: string | null; intent: string | null; status: string; rewriteCount: number; marketType: string;
  categories: string[]; confidence: number; contextComplete: boolean; kickoff: Date | null;
}, fixture: { otherBankerRows: number; priceFailure: AutoOddsFailure | null; publishedBankerOnDay?: number; verifiedPrice?: boolean }, now: Date): { publish: boolean; blocks: BankerPublishBlock[] } {
  const blocks: BankerPublishBlock[] = [];
  if (row.provenance !== BANKER_GENERATED || row.intent !== BANKER_PASS_INTENT) blocks.push("NOT_BANKER_PASS");
  if (row.status !== "PENDING_REVIEW") blocks.push("NOT_PENDING_REVIEW");
  if (row.rewriteCount > 0) blocks.push("REWRITTEN");
  if (row.marketType === SAME_GAME_DOUBLE) blocks.push("COMBO");
  if (row.categories.length !== 1 || row.categories[0] !== "BANKER") blocks.push("NOT_BANKER_ONLY");
  if (isPaidOnlyProvenance(row.provenance)) blocks.push("PAID_ONLY");
  if (row.confidence < BANKER_PASS_FLOOR) blocks.push("BELOW_FLOOR");
  if (!row.contextComplete) blocks.push("NO_MATCH_CONTEXT");
  if (fixture.priceFailure) blocks.push("PRICE_CHECK_FAILED");
  // The floor check passes an unpriced pick (for admin review); automatic publication needs a real price.
  else if (fixture.verifiedPrice === false) blocks.push("NO_VERIFIED_PRICE");
  if (!row.kickoff || row.kickoff.getTime() - now.getTime() < BANKER_PASS_MIN_LEAD_MS) blocks.push("TOO_CLOSE_TO_KICKOFF");
  if (fixture.otherBankerRows > 0) blocks.push("ANOTHER_BANKER_ON_FIXTURE");
  if ((fixture.publishedBankerOnDay ?? 0) >= BANKER_DAY_MAX) blocks.push("BANKER_DAY_FULL");
  return { publish: blocks.length === 0, blocks };
}

// ── Database side ────────────────────────────────────────────────────────────

const ATTEMPT_LOOKBACK_MS = 4 * 24 * H;

export async function loadBankerAttempts(now: Date = new Date()): Promise<BankerAttempt[]> {
  const { prisma } = await import("@/lib/prisma");
  const jobs = await prisma.aIJob.findMany({
    where: { createdAt: { gte: new Date(now.getTime() - ATTEMPT_LOOKBACK_MS) }, prompt: { contains: `"intent":"${BANKER_PASS_INTENT}"` } },
    select: { prompt: true, createdAt: true },
  });
  return jobs.map((j) => readBankerAttempt(j.prompt, j.createdAt)).filter((a): a is BankerAttempt => a !== null);
}

export async function selectBankerTargets(now: Date = new Date(), limit = BANKER_PASS_RUN_LIMIT): Promise<BankerPlan> {
  const { prisma } = await import("@/lib/prisma");
  const { earlyLaneJobIds } = await import("@/lib/vipPremiumPipeline");
  const { lopsidednessSignal } = await import("@/lib/marketConfirmed");
  const from = new Date(now.getTime() + 2 * H), until = new Date(now.getTime() + 48 * H);
  const [ledger, rows, attempts, backoffs] = await Promise.all([
    prisma.generationAttempt.findMany({
      where: { kickoff: { gte: from, lte: until }, status: "SUCCEEDED", fixtureApiId: { not: null } },
      select: { matchKey: true, fixtureApiId: true, leagueApiId: true, leagueName: true, homeTeam: true, awayTeam: true, kickoff: true, round: true, status: true },
    }),
    prisma.prediction.findMany({
      where: { kickoff: { gte: from, lte: until }, status: { not: "ARCHIVED" } },
      select: { fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, status: true, provenance: true, marketType: true, aiJobId: true, categories: { select: { category: true } } },
    }),
    loadBankerAttempts(now),
    prisma.appLock.findMany({ where: { key: { startsWith: BANKER_PASS_BACKOFF_LOCK_PREFIX }, expiresAt: { gt: now } }, select: { key: true } }),
  ]);
  const early = await earlyLaneJobIds(rows.map((r) => r.aiJobId));
  // The strongest side the CACHED market shows (a day-old quote at most): a pre-filter only, no provider call.
  const keys = ledger.map((l) => l.matchKey);
  const quotes = keys.length ? await prisma.fixtureOddsCache.findMany({ where: { matchKey: { in: keys } }, select: { matchKey: true, oddsJson: true, fetchedAt: true } }) : [];
  const byKey = new Map(quotes.map((q) => [q.matchKey, q]));
  const marketSignal = new Map<number, number | null>();
  for (const l of ledger) {
    const q = byKey.get(l.matchKey);
    const fresh = q?.fetchedAt && now.getTime() - q.fetchedAt.getTime() <= 24 * H;
    const s = fresh ? lopsidednessSignal(q!.oddsJson as never) : null;
    if (l.fixtureApiId != null) marketSignal.set(l.fixtureApiId, s ? s.probability : null);
  }
  return planBankerTargets({
    ledger: ledger.filter((l) => l.kickoff).map((l) => ({ ...l, kickoff: l.kickoff! })),
    rows: rows.map((r) => ({ ...r, categories: r.categories.map((c) => c.category), earlyLane: !!r.aiJobId && early.has(r.aiJobId) })),
    attempts, marketSignal,
    backingOff: new Set(backoffs.map((b) => Number(b.key.slice(BANKER_PASS_BACKOFF_LOCK_PREFIX.length))).filter(Number.isFinite)),
    now, limit,
  });
}

export async function backOffBankerFixture(fixtureApiId: number, now: Date = new Date()): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  const key = `${BANKER_PASS_BACKOFF_LOCK_PREFIX}${fixtureApiId}`;
  const expiresAt = new Date(now.getTime() + BANKER_PASS_RETRY_BACKOFF_MS);
  await prisma.appLock.upsert({ where: { key }, create: { key, holder: "banker-pass", acquiredAt: now, expiresAt }, update: { acquiredAt: now, expiresAt } })
    .catch((error) => console.error("[banker-pass] could not record retry backoff", error));
}

/**
 * Publish a Banker-pass draft that clears bankerAutoPublishVerdict, re-checked
 * against the row as persisted, the fixture as it stands and the cached price.
 * At the floor but blocked: left PENDING_REVIEW for an admin. Below the floor:
 * archived (it was never public). Publication goes through applyReviewAction,
 * the same transition and NEW_PREDICTION event a bulk publish uses.
 */
export async function settleBankerDraft(predictionId: string, actorId: string, now: Date = new Date()): Promise<{ outcome: "published" | "held" | "archived"; blocks: BankerPublishBlock[] }> {
  const { prisma } = await import("@/lib/prisma");
  const { applyReviewAction, KickoffPassedError } = await import("@/lib/predictions");
  const { automaticOddsFailure } = await import("@/lib/autoOddsFloor");
  const { findSelection, toBookmakerSelection } = await import("@/lib/odds");
  const { devigProbability } = await import("@/lib/marketConfirmed");
  const row = await prisma.prediction.findUnique({ where: { id: predictionId }, include: { categories: true, aiJob: { select: { prompt: true } } } });
  if (!row) return { outcome: "held", blocks: ["NOT_BANKER_PASS"] };
  let intent: string | null = null;
  try { intent = JSON.parse(row.aiJob?.prompt ?? "{}")?.intent ?? null; } catch { /* fails closed below */ }
  const key = matchKey(row);
  const { lagosDayBounds } = await import("@/lib/lagosDate");
  const dayStart = row.kickoff ? lagosDayBounds(0, row.kickoff).start : null;
  const [others, quote, onDay] = await Promise.all([
    row.fixtureApiId != null
      ? prisma.prediction.count({ where: { id: { not: row.id }, fixtureApiId: row.fixtureApiId, status: { not: "ARCHIVED" }, categories: { some: { category: "BANKER" } } } })
      : Promise.resolve(0),
    key ? prisma.fixtureOddsCache.findUnique({ where: { matchKey: key }, select: { oddsJson: true } }) : Promise.resolve(null),
    dayStart ? prisma.prediction.count({ where: { status: "PUBLISHED", kickoff: { gte: dayStart, lt: new Date(dayStart.getTime() + 24 * H) }, categories: { some: { category: "BANKER" } } } }) : Promise.resolve(0),
  ]);
  const categories = row.categories.map((c) => c.category);
  const verdict = bankerAutoPublishVerdict({ ...row, intent, categories },
    { otherBankerRows: others, priceFailure: automaticOddsFailure((quote?.oddsJson as never) ?? null, row.marketType, row.selection), publishedBankerOnDay: onDay,
      verifiedPrice: verifiedPrice((quote?.oddsJson as never) ?? null, row.marketType, row.selection, { findSelection, toBookmakerSelection, devigProbability }) }, now);
  try {
    if (verdict.publish) { await applyReviewAction(row, "PUBLISH", actorId); return { outcome: "published", blocks: [] }; }
    if (verdict.blocks.includes("BELOW_FLOOR") && row.status === "PENDING_REVIEW" && intent === BANKER_PASS_INTENT) {
      await applyReviewAction(row, "ARCHIVE", actorId);
      return { outcome: "archived", blocks: verdict.blocks };
    }
  } catch (error) {
    if (error instanceof KickoffPassedError) return { outcome: "held", blocks: ["TOO_CLOSE_TO_KICKOFF"] };
    // Two free picks already on the match: held (never archived) for an administrator.
    if (isFreeSingleCapError(error)) return { outcome: "held", blocks: ["MATCH_FULL"] };
    throw error;
  }
  return { outcome: "held", blocks: verdict.blocks };
}

/** Is there a real cached price for this exact selection (Draw No Bet: derivable from 1X2)? */
function verifiedPrice(odds: any, marketType: string, selection: unknown, h: { findSelection: any; toBookmakerSelection: any; devigProbability: any }): boolean {
  if (!odds) return false;
  if (marketType === "DRAW_NO_BET") return !!h.devigProbability(odds, "Match Winner", "Home") && !!h.devigProbability(odds, "Match Winner", "Away");
  const mapped = h.toBookmakerSelection(marketType, selection);
  const median = mapped ? h.findSelection(odds, mapped.market, mapped.value)?.median : null;
  return typeof median === "number" && Number.isFinite(median);
}
