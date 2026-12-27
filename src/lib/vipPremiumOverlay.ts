import { GENERATION_TIERS, isSeniorWomensCompetition, leaguePriorityRank } from "@/lib/leagues";
import { VIP_PROXY_LEAGUE_IDS } from "@/lib/ai/generationRisk";
import { GENERATE_FROM_HOURS, GENERATE_UNTIL_HOURS, SAME_DAY_GENERATE_FROM_HOURS } from "@/lib/generation/window";
import type { FixtureOdds } from "@/lib/odds";
import { lagosDateKey } from "@/lib/lagosDate";
import {
  lopsidednessSignal,
  sellableSignal,
  MC_MIN_BOOKMAKERS,
  MC_MAX_QUOTE_AGE_MS,
  MC_MIN_MARKET_PROBABILITY,
  MC_MIN_MODEL_CONFIDENCE,
} from "@/lib/marketConfirmed";
import {
  DEDICATED_PAID_PROVENANCES,
  PAID_ONLY_PROVENANCES,
  PREMIUM_CONFIDENCE_FLOOR,
  VIP_CONFIDENCE_FLOOR,
  paidFixtureKey,
} from "@/lib/geniusCuration";
import { GOALS_GENERATED_PROVENANCE } from "@/lib/goalsGeneration";
import { calibratedPaidConfidence } from "@/lib/paidConfidenceCalibration";
import { paidMetalsEnabled, assessMetal, marketFamily } from "@/lib/paidMetals";

/**
 * The dedicated VIP/PREMIUM pass as a post-ordinary OVERLAY: pure rules. No
 * database, no network. The reads and writes live in src/lib/vipPremiumPipeline.ts
 * and the run in src/lib/generation/worker.ts (runVipPremiumGeneration).
 *
 * WHY AN OVERLAY. The pass used to target only PENDING ledger rows, fixtures
 * ordinary generation had not claimed yet. Audited over its first scheduled
 * runs (19–28 Sep 2026) it made ZERO model calls in 871 runs. Ordinary generation claims a paid-scope fixture a
 * median 8 minutes after discovery, at ~44h before kickoff, so the pass saw
 * each fixture about once, and never with a fresh quote: in paid scope the
 * books do not price until ~24h before kickoff (0 of 225 fetches returned a
 * quote 24–48h out; 65% did 12–24h out, all the misses lower-league FA Cup
 * ties). The 20-minute reservation (paidTierGrace.ts) could not help: the queue
 * ignores nextAttemptAt on PENDING rows, and 20 minutes at 44h buys no quote.
 *
 * So, like the Goals pass, this targets fixtures ordinary generation has
 * ALREADY covered (ledger SUCCEEDED, ordinary rows present). It never reads or
 * writes a PENDING ledger row, so it cannot race ordinary generation, cannot
 * consume a fixture, and sees each fixture on every run until it is priced.
 * Ordinary generation is unchanged. The overlay adds at most one paid pick.
 */

// ── Scope ────────────────────────────────────────────────────────────────────

/**
 * The competitions this pass always considers.
 *
 * Stated explicitly rather than read as "the first twelve of the priority
 * order" (VIP_PROXY_LEAGUE_IDS). That proxy still decides ordinary
 * generation's calibration route and ordinary VIP curation, unchanged. But the
 * comment beside it promised the European club competitions, and the slice
 * actually holds the big five's domestic cups instead, so a Champions League
 * night never reached this pass. Here the proxy twelve are joined by UCL, UEL,
 * UECL, the World Cup and the Euros.
 */
export const PAID_CORE_LEAGUE_IDS: readonly number[] = [...new Set([...VIP_PROXY_LEAGUE_IDS, 2, 3, 848, 1, 4])];

/**
 * National-team competitions: the Nations League and the World Cup / Euro /
 * AFCON qualifiers (now at the head of GENERATION_TIERS.SECONDARY; friendlies,
 * which field experimental sides the books price loosely, stay out).
 */
export const PAID_NATIONAL_TEAM_LEAGUE_IDS: readonly number[] = [5, 32, 960, 34, 29, 36];

/**
 * Where the pass may look when the core is thin: the men's SECONDARY leagues
 * plus national-team competitions. Senior women's leagues are left out — their
 * books are thinner and their quotes rarely reach MC_MIN_BOOKMAKERS.
 *
 * WHY. Under FIFA's merged autumn window (21 Sep – 6 Oct 2026) the core had no
 * fixtures for two weeks and VIP/PREMIUM carried nothing, while ordinary
 * generation had already widened (generation/coverage.ts). Nothing about the
 * BAR changes for these fixtures: the same fresh quote, books, market floors,
 * model floors and gap apply. The league list was only ever a proxy for "the
 * market prices this well"; the gate checks that directly.
 */
export const PAID_WIDENED_LEAGUE_IDS: readonly number[] = [...new Set([
  ...(GENERATION_TIERS.SECONDARY as readonly number[]).filter((id) => !isSeniorWomensCompetition(id)),
  ...PAID_NATIONAL_TEAM_LEAGUE_IDS,
])].filter((id) => !PAID_CORE_LEAGUE_IDS.includes(id));

/** Every competition a dedicated paid pick may come from, core or widened. */
export const PAID_ANY_LEAGUE_IDS: readonly number[] = [...PAID_CORE_LEAGUE_IDS, ...PAID_WIDENED_LEAGUE_IDS];

/**
 * Thin-day extension (24 Dec 2026 emergency): on Christmas Eve the whole
 * paid scope held 7 fixtures and on Christmas Day 2, while 69/87 fixtures
 * existed — competitors fed subscribers, we structurally could not. When
 * covered paid-scope fixtures in the window fall below the thin threshold,
 * the dedicated pass may also target men's FALLBACK leagues, and below the
 * very-thin threshold men's DEEP_FALLBACK too — behind the IDENTICAL gate
 * (fresh quote, 5+ books, 75–87% band, gap, model floors). The league list
 * is a proxy for "the market prices this well"; the gate checks that
 * directly, so no quality bar moves. PAID_THIN_DAY_SCOPE=off rolls back.
 */
export const PAID_THIN_DAY_FALLBACK_LEAGUE_IDS: readonly number[] = [...new Set(
  (GENERATION_TIERS.FALLBACK as readonly number[]).filter((id) => id !== 10 && !isSeniorWomensCompetition(id)), // 10 = friendlies: experimental sides stay out
)].filter((id) => !PAID_ANY_LEAGUE_IDS.includes(id));
export const PAID_THIN_DAY_DEEP_LEAGUE_IDS: readonly number[] = [...new Set(
  (GENERATION_TIERS.DEEP_FALLBACK as readonly number[]).filter((id) => !isSeniorWomensCompetition(id)),
)].filter((id) => !PAID_ANY_LEAGUE_IDS.includes(id) && !PAID_THIN_DAY_FALLBACK_LEAGUE_IDS.includes(id));
/** Widest scope the pass can ever target, thin days included. */
export const PAID_WIDEST_LEAGUE_IDS: readonly number[] = [
  ...PAID_ANY_LEAGUE_IDS, ...PAID_THIN_DAY_FALLBACK_LEAGUE_IDS, ...PAID_THIN_DAY_DEEP_LEAGUE_IDS,
];

/**
 * Fewer covered core fixtures than this inside the window and the pass widens.
 * Re-decided on every run from the ledger, like adaptive coverage, so there is
 * no break mode to switch off: once the core is back it stops widening.
 * 3 is half the measured ~6.4 paid-eligible fixtures on a normal day.
 */
export const PAID_THIN_CORE_MIN = 3;

export type PaidScope = { leagueIds: ReadonlySet<number>; widened: boolean; coreFixtures: number; thinDay?: "fallback" | "deep" | null; paidScopeFixtures?: number };

/**
 * PAID_WIDENED_SCOPE: on (default) | off.
 *
 * Widened competitions are ALWAYS eligible, behind the identical market gate
 * (fresh quote, 5+ books, 75-87% band, gap, model floor). The league list was
 * only ever a proxy for "the market prices this well" and the gate checks
 * that directly, so restricting widened leagues to thin-core days threw away
 * qualified supply on exactly the days quota went unused — the largest
 * intentional funnel loss in the Nov 2026 audit. Nothing about the bar
 * changes; only where a qualifying pick may come from. Core fixtures keep
 * ranking priority through leaguePriorityRank in qualifyVipPremiumTargets.
 * PAID_WIDENED_SCOPE=off restores thin-day-only widening with no deploy.
 */
function clampEnvInt(raw: string | undefined, fallback: number, lo: number, hi: number): number {
  const v = Number(raw);
  return Number.isFinite(v) && raw?.trim() ? Math.min(hi, Math.max(lo, Math.floor(v))) : fallback;
}

export function paidWidenedScopeAlways(env: Record<string, string | undefined> = process.env): boolean {
  return (env.PAID_WIDENED_SCOPE ?? "").trim().toLowerCase() !== "off";
}

/** Which competitions this run may target, from the covered ledger rows inside the window. Pure. */
export function paidScopeFor(
  ledger: ReadonlyArray<{ leagueApiId: number | null; kickoff: Date; status: string }>,
  now: Date,
  env: Record<string, string | undefined> = process.env,
): PaidScope {
  // Count from now, not the 12h generation lead: today's covered fixtures
  // are supply subscribers can still use, and excluding them would trigger
  // the thin-day extension every healthy morning.
  const covered = ledger.filter((l) => l.status === "SUCCEEDED" && l.kickoff.getTime() > now.getTime() && l.kickoff.getTime() <= now.getTime() + paidLookaheadHours(env) * 3_600_000);
  const coreFixtures = covered.filter((l) => PAID_CORE_LEAGUE_IDS.includes(l.leagueApiId ?? -1)).length;
  const paidScopeFixtures = covered.filter((l) => PAID_ANY_LEAGUE_IDS.includes(l.leagueApiId ?? -1)).length;
  const widened = paidWidenedScopeAlways(env) || coreFixtures < PAID_THIN_CORE_MIN;
  const base = widened ? PAID_ANY_LEAGUE_IDS : PAID_CORE_LEAGUE_IDS;
  // Thin-day extension: thresholds env-tunable, defaults 12 / 5 covered
  // paid-scope fixtures in the 72h window (normal day ~19+; 24–25 Dec 2026
  // measured 7 and 2 in-scope fixtures on the whole slate).
  const thinMin = clampEnvInt(env.PAID_THIN_SLATE_MIN, 12, 0, 60);
  const veryThinMin = clampEnvInt(env.PAID_VERY_THIN_SLATE_MIN, 5, 0, 60);
  const thinDayEnabled = (env.PAID_THIN_DAY_SCOPE ?? "").trim().toLowerCase() !== "off";
  let thinDay: "fallback" | "deep" | null = null;
  let leagueIds = base;
  // Paid metals (24 Dec 2026): paid tier gets the best pipeline from ALL
  // leagues — top, medium and small — every day, not only thin days. The
  // identical gate decides quality; league priority still ranks core first.
  // Friendlies (experimental sides) and senior women's (thin books) remain
  // out for data quality, as in PAID_WIDEST_LEAGUE_IDS. PAID_METALS=off
  // restores thin-day-only extension.
  if (paidMetalsEnabled(env)) {
    return { leagueIds: new Set(PAID_WIDEST_LEAGUE_IDS), widened: true, coreFixtures, thinDay: "deep", paidScopeFixtures };
  }
  if (thinDayEnabled && paidScopeFixtures < veryThinMin) {
    thinDay = "deep";
    leagueIds = [...base, ...PAID_THIN_DAY_FALLBACK_LEAGUE_IDS, ...PAID_THIN_DAY_DEEP_LEAGUE_IDS];
  } else if (thinDayEnabled && paidScopeFixtures < thinMin) {
    thinDay = "fallback";
    leagueIds = [...base, ...PAID_THIN_DAY_FALLBACK_LEAGUE_IDS];
  }
  return { leagueIds: new Set(leagueIds), widened, coreFixtures, thinDay, paidScopeFixtures };
}

/**
 * The same thin-day test for ordinary paid curation, from one Lagos day's
 * published rows rather than the generation ledger: fewer than
 * PAID_THIN_CORE_MIN distinct core-competition fixtures on the day. Pure.
 *
 * WHY. Ordinary picks reach VIP only on the VIP calibration route, which only
 * core competitions take. On an international-break day there are none: on
 * 13 Nov 2026 42 singles were published (AFCON qualifiers, Nations League,
 * Welsh Cup) and not one was a VIP-route pick, so VIP carried only the
 * dedicated pass's two. The dedicated pass already widens on such days; this
 * lets curation widen too, behind the market check in assessPaidCuration.
 */
export function paidCurationWidened(
  rows: ReadonlyArray<{ id: string; leagueApiId: number | null; fixtureApiId?: number | null; homeTeamApiId?: number | null; awayTeamApiId?: number | null; kickoff?: Date | null }>,
  env: Record<string, string | undefined> = process.env,
): boolean {
  // Same default as the dedicated pass (paidWidenedScopeAlways): widened
  // competitions are always eligible behind assessPaidCuration's market gate.
  if (paidWidenedScopeAlways(env)) return true;
  const core = new Set(rows.filter((r) => PAID_CORE_LEAGUE_IDS.includes(r.leagueApiId ?? -1)).map((r) => paidFixtureKey(r)));
  return core.size < PAID_THIN_CORE_MIN;
}

/** Label recorded on AIJob.prompt.intent. It is also how attempts and the daily quota are counted. */
export const VIP_PREMIUM_INTENT = "VIP_PREMIUM" as const;

/**
 * The market bar for each tier.
 *
 * VIP reuses MC_MIN_MARKET_PROBABILITY rather than restating 75, because it IS
 * that bar — the gate's own floor, unchanged.
 *
 * PREMIUM's 80 is the measured separator. Over 206 settled paid-tier-eligible
 * rows, raising the MODEL confidence floor from 75 to 80 moved the strike rate
 * 76.2% -> 78.8% while cutting the sample from 206 to 33. Raising the MARKET
 * floor from 75 to 80 moved it 84.2% -> 86.5% on a larger surviving sample
 * (n=57 -> n=37). The market is what separates the tiers.
 */
export const VIP_MARKET_FLOOR = MC_MIN_MARKET_PROBABILITY;
export const PREMIUM_MARKET_FLOOR = 80;

/**
 * Fixtures generated per run. A multi-market paid job takes ~25s (measured
 * 23.6–26.8s). One per run was sized for a 30s scheduler client budget, but
 * on Boxing Day 2026 it was the artificial ceiling: quota 32/48 went mostly
 * unspent (13 model calls that day) while qualified fixtures left the
 * attempt window unattempted. So a run may now attempt up to
 * VIP_PREMIUM_RUN_LIMIT_MAX fixtures, but ONLY when at least that many are
 * qualified and waiting — a thin day still attempts one, exactly as before.
 * Attempts run sequentially inside the worker's soft deadline, and the
 * per-kickoff-day quota and daily spend cap are unchanged.
 * PAID_RUN_LIMIT=1 rolls back with no deploy (clamp 1..3).
 */
export const VIP_PREMIUM_RUN_LIMIT = 1;
export const VIP_PREMIUM_RUN_LIMIT_MAX = 3;

export function paidRunLimit(qualified: number, env: Record<string, string | undefined> = process.env): number {
  const cap = clampEnvInt(env.PAID_RUN_LIMIT, VIP_PREMIUM_RUN_LIMIT_MAX, 1, VIP_PREMIUM_RUN_LIMIT_MAX);
  return qualified >= cap ? cap : VIP_PREMIUM_RUN_LIMIT;
}

/**
 * How close to kickoff the dedicated pass may still attempt a fixture.
 * PAID_MIN_LEAD_HOURS, default 3, clamped 3..12. The old edge was
 * GENERATE_FROM_HOURS (12): books price ~24h out, so the usable window was
 * roughly 12-24h before kickoff and qualified fixtures died unattempted at
 * the 12h edge. Inside 12h prices are firmer and more books quote; the
 * fresh-quote gate, books floor, market band and model floors are
 * unchanged, and auto-publication still refuses under
 * PAID_MIN_PUBLISH_LEAD_MS. Picks attempted inside 12h are flagged as late
 * adds (isLateAdd) so subscribers and admin can see they landed late.
 * PAID_MIN_LEAD_HOURS=12 restores the old window with no deploy.
 */
export function paidMinLeadHours(env: Record<string, string | undefined> = process.env): number {
  return clampEnvInt(env.PAID_MIN_LEAD_HOURS, 3, 3, GENERATE_FROM_HOURS);
}

/** A pick attempted/published inside the old 12h window edge is a late add. */
export const PAID_LATE_ADD_WITHIN_HOURS = GENERATE_FROM_HOURS;
export function isLateAdd(kickoff: Date, at: Date): boolean {
  const lead = kickoff.getTime() - at.getTime();
  return lead >= 0 && lead < PAID_LATE_ADD_WITHIN_HOURS * 3_600_000;
}

/**
 * Most fixtures one run will price itself. One api-football call each. The
 * existing cap, unchanged.
 */
export const VIP_PREMIUM_ODDS_WARM_LIMIT = 12;

/**
 * The overlay only spends an odds call on a fixture this close to kickoff.
 *
 * Measured, not chosen: over 19–29 Sep, 0 of 225 on-demand and scheduled
 * fetches returned a quote for a paid-scope fixture 24–48h before kickoff,
 * against 65% at 12–24h (100% for the league fixtures; the misses were
 * lower-league FA Cup ties the books never priced). Warming earlier buys an
 * empty response. It equals ODDS_NEAR_KICKOFF_WINDOW_MS, where the odds
 * workload starts re-pricing hourly, for the same reason.
 *
 * Eligibility is NOT narrowed: a fixture 24–48h out that already carries a
 * fresh qualifying quote is still a target.
 */
export const VIP_PREMIUM_WARM_WITHIN_MS = 72 * 3_600_000;

/**
 * A fixture whose last on-demand fetch came back empty is not re-asked sooner
 * than this. Equals ODDS_FAILED_RETRY_MS for the same reason: a market that
 * opens late is picked up the same day without re-spending a call every run.
 */
export const VIP_PREMIUM_WARM_RETRY_MS = 60 * 60_000;

/** How long a fixture whose generation threw is left alone. Same as the Goals pass. */
export const VIP_PREMIUM_RETRY_BACKOFF_MS = 6 * 3_600_000;

/** AppLock key prefix for that backoff — the lease table the generation run already uses. */
export const VIP_PREMIUM_BACKOFF_LOCK_PREFIX = "vip-premium-retry:";

// ── Target planning ─────────────────────────────────────────────────────────

/** A GenerationAttempt row. Only SUCCEEDED rows are ever targets. */
export type OverlayLedgerRow = {
  matchKey: string;
  fixtureApiId: number | null;
  leagueApiId: number | null;
  leagueName: string | null;
  homeTeam: string;
  awayTeam: string;
  kickoff: Date;
  round: string | null;
  status: string;
};

/** A prediction on a fixture in the window. */
export type OverlayFixtureRow = {
  id: string;
  fixtureApiId: number | null;
  homeTeamApiId: number | null;
  awayTeamApiId: number | null;
  kickoff: Date | null;
  status: string;
  provenance: string | null;
  contextComplete: boolean;
  /**
   * Written by the early lane (AIJob intent EARLY_FREE). Optional: callers that
   * do not know leave it undefined, which keeps the previous behaviour.
   */
  earlyLane?: boolean;
};

/** A previous VIP_PREMIUM-intent AIJob, read from its stored prompt. `kickoff` is null on a prompt that did not record it. */
export type OverlayAttempt = { fixtureApiId: number | null; createdAt: Date; kickoff?: Date | null };

/**
 * The Lagos day an attempt counts against: its fixture's kickoff day.
 *
 * WHY KICKOFF, NOT CREATION. The window reaches 48h ahead, and the pass ranks
 * targets by market strength across that whole window. Counted by the day the
 * call was made, the quota was spent in a burst just after midnight on
 * whichever fixtures were priced then, often tomorrow's. On 13 Nov 2026 the
 * eight attempts all ran between 00:05 and 02:35 Lagos time, four of them on
 * 14 Nov fixtures; the pass then stood down on 75 runs while that day's own
 * later fixtures went unattempted. Counting by kickoff day gives every day its
 * own eight. An attempt whose prompt has no kickoff counts against the day it
 * was made, which is what the old rule did.
 */
export function attemptKickoffDay(a: OverlayAttempt): string {
  return lagosDateKey(a.kickoff ?? a.createdAt);
}

/** Attempts per kickoff day. Pure. */
export function attemptsByKickoffDay(attempts: readonly OverlayAttempt[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const a of attempts) m.set(attemptKickoffDay(a), (m.get(attemptKickoffDay(a)) ?? 0) + 1);
  return m;
}

export type OverlayCandidate = {
  matchKey: string;
  fixtureApiId: number;
  leagueApiId: number;
  leagueName: string | null;
  homeTeam: string;
  awayTeam: string;
  homeTeamApiId: number;
  awayTeamApiId: number;
  kickoff: Date;
  round: string | null;
  /** Admitted only because its kickoff day has quota its own core fixtures can never use (PAID_SPARE_QUOTA_WIDENING=on). */
  viaSpareQuota?: true;
  /**
   * Its only ordinary rows came from the early lane (cache-only evidence), so
   * their context is not relied on: the paid pass fetches fresh evidence when it
   * generates, and its own draft must be contextComplete to be published.
   */
  refreshesEarlyEvidence?: true;
  /** Kickoff is inside the old 12h window edge: a late add if it promotes. */
  lateAdd?: true;
};

/**
 * THE EARLY LANE DOES NOT DECIDE PAID PICKS (owner decision, 23 Nov 2026).
 *
 * Early-lane rows are written days ahead from CACHED evidence only. They may
 * still mark a fixture as covered (the regular generator never revisits a
 * fixture that has any row, so without this the fixture could never get a paid
 * pick), but nothing else about them reaches paid selection:
 *  - their match context is ignored: the paid pass fetches its own evidence and
 *    its own draft must be contextComplete to publish (paidAutoPublishVerdict);
 *  - an unpublished early row is not an "existing pick" the paid draft must avoid
 *    or may not repeat (paidRepeatRows); a PUBLISHED one is, like any free pick,
 *    because a reader can already see it;
 *  - paid curation never admits an early row (geniusCuration.ts, earlyLane).
 * Production, 30 days to 23 Nov 2026: 27 core-league fixtures covered only by
 * the early lane without context, 0 paid picks; regular-generation core
 * fixtures with context, 120 paid picks from 367.
 */
export function paidRepeatRows<T extends { status: string; earlyLane?: boolean }>(rows: readonly T[]): T[] {
  return rows.filter((r) => !(r.earlyLane && r.status !== "PUBLISHED"));
}

export type OverlaySkipReason =
  | "OUTSIDE_WINDOW"
  | "OUT_OF_SCOPE" // not in this run's paid scope (paidScopeFor)
  | "NOT_YET_GENERATED" // the ledger row is not SUCCEEDED, or no ordinary row exists yet
  | "NO_MATCH_CONTEXT"
  | "HAS_DEDICATED_PAID" // a live dedicated paid row already exists: one paid pick per fixture
  | "ALREADY_ATTEMPTED" // this pass already spent a model call on it
  | "BACKING_OFF";

export type OverlayPlan = {
  candidates: OverlayCandidate[];
  considered: number;
  skipped: Partial<Record<OverlaySkipReason, number>>;
  /** The core was thin, so this run also looked at PAID_WIDENED_LEAGUE_IDS. */
  widened: boolean;
  /** Covered core fixtures inside the window — what decided `widened`. */
  coreFixtures: number;
  /**
   * Widened-scope fixtures that pass every other rule and sit on a kickoff day
   * with spare quota (spareQuotaSlotsByDay). Under "on" they are also in
   * `candidates`, flagged viaSpareQuota; under "shadow" they are ONLY listed
   * here, so live behaviour is unchanged.
   */
  spareQuota?: { mode: SpareQuotaMode; eligible: OverlayCandidate[] };
};

const LIVE_STATUSES = new Set(["DRAFT", "PENDING_REVIEW", "APPROVED", "PUBLISHED"]);
const isDedicatedPaid = (provenance: string | null) => (DEDICATED_PAID_PROVENANCES as readonly string[]).includes(provenance ?? "");

/** An ordinary-generation row: not produced by the Goals pass or a dedicated paid pass. */
const isOrdinary = (r: OverlayFixtureRow) => r.provenance !== GOALS_GENERATED_PROVENANCE && !isDedicatedPaid(r.provenance);

/**
 * How far ahead the paid pass may look, in hours before kickoff.
 * PAID_LOOKAHEAD_HOURS, default 72, clamped to the ordinary window
 * (GENERATE_UNTIL_HOURS, 48) .. 96.
 *
 * WHY. A dry Tuesday still has Wednesday's fixtures. Looking 72h ahead lets
 * qualified picks for the next two days publish early, so subscribers see
 * picks every day instead of an empty feed on thin slates. Honest limits:
 * eligibility still requires ordinary coverage (SUCCEEDED ledger row; the
 * early lane covers 48-120h out, and its rows mark coverage without deciding
 * the pick) AND a fresh qualifying quote, and books rarely price paid-scope
 * fixtures more than ~24h out (see VIP_PREMIUM_WARM_WITHIN_MS). So the
 * look-ahead mainly banks picks the moment quotes open, a day earlier than
 * the old 48h edge allowed, and never invents a price that is not there.
 * One dedicated pick per fixture and per-kickoff-day quota are unchanged, so
 * looking ahead cannot spend tomorrow's quota today.
 */
export function paidLookaheadHours(env: Record<string, string | undefined> = process.env): number {
  const raw = Number(env.PAID_LOOKAHEAD_HOURS);
  if (!Number.isFinite(raw) || raw <= 0) return 72;
  return Math.min(96, Math.max(GENERATE_UNTIL_HOURS, Math.round(raw)));
}

/** The paid-generation window: paidMinLeadHours..paidLookaheadHours before kickoff. */
export function inVipPremiumWindow(kickoff: Date, now: Date, env: Record<string, string | undefined> = process.env): boolean {
  const k = kickoff.getTime();
  if (Number.isNaN(k)) return false;
  return k >= now.getTime() + paidMinLeadHours(env) * 3_600_000 && k <= now.getTime() + paidLookaheadHours(env) * 3_600_000;
}

/**
 * Which covered fixtures may take a paid-tier attempt — before odds.
 *
 * Pure so the overlay's rules (SUCCEEDED only, paid scope only, one dedicated
 * pick per fixture, one attempt per fixture) are pinned without a database.
 * Order: soonest kickoff first, which is also the order odds are warmed in.
 */
export function planVipPremiumCandidates(input: {
  ledger: readonly OverlayLedgerRow[];
  rows: readonly OverlayFixtureRow[];
  attempts: readonly OverlayAttempt[];
  backingOff?: ReadonlySet<number>;
  now: Date;
  /** This run's competitions. Defaults to paidScopeFor(ledger, now). */
  scope?: PaidScope;
  /** VERIFICATION ONLY (scripts/verify-vip-premium-pass.ts): drops the paid-scope restriction. */
  anyLeague?: boolean;
  /** Spare kickoff-day quota (Sprint 09). Absent or "off": exactly the previous behaviour. */
  spareQuota?: { mode: SpareQuotaMode; slots: ReadonlyMap<string, number> };
}): OverlayPlan {
  const skipped: OverlayPlan["skipped"] = {};
  const skip = (r: OverlaySkipReason) => (skipped[r] = (skipped[r] ?? 0) + 1);

  const scope = input.scope ?? paidScopeFor(input.ledger, input.now);
  const attempted = new Set(input.attempts.map((a) => a.fixtureApiId).filter((id): id is number => id != null));
  // Live rows per fixture, by provider id and by the team/day key, so a row
  // that predates fixtureApiId is still found.
  const byFixture = new Map<string, OverlayFixtureRow[]>();
  for (const r of input.rows) {
    if (!LIVE_STATUSES.has(r.status)) continue;
    const keys = [r.fixtureApiId != null ? `f${r.fixtureApiId}` : null, paidFixtureKey(r)].filter((k): k is string => !!k);
    for (const k of keys) (byFixture.get(k) ?? byFixture.set(k, []).get(k)!).push(r);
  }

  const candidates: OverlayCandidate[] = [];
  const spareMode = input.spareQuota?.mode ?? "off";
  const spareEligible: OverlayCandidate[] = [];
  for (const l of input.ledger) {
    if (!inVipPremiumWindow(l.kickoff, input.now)) { skip("OUTSIDE_WINDOW"); continue; }
    let viaSpare = false;
    if (!input.anyLeague && !scope.leagueIds.has(l.leagueApiId ?? -1)) {
      // Only inside VIP_PREMIUM_WARM_WITHIN_MS (24h) of kickoff. Core fixtures
      // enter the ledger 37-48h before their own kickoff, so by the time a
      // widened fixture is this close, every core fixture of its Lagos day is
      // already in the ledger and reserved (measured: scripts/
      // measure-paid-opportunity.ts section L). Earlier than that a later core
      // fixture of the day might not be discovered yet.
      // ...and only once the END of its Lagos day is within
      // SPARE_QUOTA_DAY_END_LEAD_MS: core fixtures are discovered at least 37h
      // before kickoff (measured), so 30h before the day ends every core
      // fixture of that day is in the ledger. Without this, an overnight
      // widened fixture (Brazil, the Americas: ~00:00-02:00 Lagos) could be
      // admitted before that evening's core fixtures were discovered.
      viaSpare = spareMode !== "off"
        && PAID_WIDENED_LEAGUE_IDS.includes(l.leagueApiId ?? -1)
        && l.kickoff.getTime() - input.now.getTime() <= VIP_PREMIUM_WARM_WITHIN_MS
        && lagosDayEnd(l.kickoff) - input.now.getTime() <= SPARE_QUOTA_DAY_END_LEAD_MS
        && (input.spareQuota!.slots.get(lagosDateKey(l.kickoff)) ?? 0) > 0;
      // Counted exactly as before under shadow, so every existing counter is unchanged.
      if (!viaSpare || spareMode === "shadow") skip("OUT_OF_SCOPE");
      if (!viaSpare) continue;
    }
    const countSkip = (r: OverlaySkipReason) => { if (!viaSpare || spareMode === "on") skip(r); };
    const rows = [...new Set([...(l.fixtureApiId != null ? byFixture.get(`f${l.fixtureApiId}`) ?? [] : []), ...(byFixture.get(l.matchKey) ?? [])])];
    const ordinary = rows.filter(isOrdinary);
    const [homeId, awayId] = l.matchKey.split("-").map(Number);
    if (l.status !== "SUCCEEDED" || l.fixtureApiId == null || l.leagueApiId == null || ordinary.length === 0 || !Number.isFinite(homeId) || !Number.isFinite(awayId)) {
      countSkip("NOT_YET_GENERATED");
      continue;
    }
    // Evidence is judged on rows that fetched their own (never the early lane's
    // cache-only rows). Covered by the early lane alone: the paid pass fetches.
    const regular = ordinary.filter((r) => !r.earlyLane);
    const refreshesEarlyEvidence = regular.length === 0;
    if (!refreshesEarlyEvidence && !regular.some((r) => r.contextComplete)) { countSkip("NO_MATCH_CONTEXT"); continue; }
    if (rows.some((r) => isDedicatedPaid(r.provenance))) { countSkip("HAS_DEDICATED_PAID"); continue; }
    if (attempted.has(l.fixtureApiId)) { countSkip("ALREADY_ATTEMPTED"); continue; }
    if (input.backingOff?.has(l.fixtureApiId)) { countSkip("BACKING_OFF"); continue; }
    const candidate: OverlayCandidate = {
      matchKey: l.matchKey, fixtureApiId: l.fixtureApiId, leagueApiId: l.leagueApiId, leagueName: l.leagueName,
      homeTeam: l.homeTeam, awayTeam: l.awayTeam, homeTeamApiId: homeId, awayTeamApiId: awayId,
      kickoff: l.kickoff, round: l.round,
      ...(viaSpare ? { viaSpareQuota: true as const } : {}),
      ...(refreshesEarlyEvidence ? { refreshesEarlyEvidence: true as const } : {}),
      ...(isLateAdd(l.kickoff, input.now) ? { lateAdd: true as const } : {}),
    };
    if (viaSpare) spareEligible.push(candidate);
    if (!viaSpare || spareMode === "on") candidates.push(candidate);
  }
  const byKickoff = (a: OverlayCandidate, b: OverlayCandidate) => a.kickoff.getTime() - b.kickoff.getTime() || a.matchKey.localeCompare(b.matchKey);
  candidates.sort(byKickoff);
  spareEligible.sort(byKickoff);
  return {
    candidates, considered: input.ledger.length, skipped, widened: scope.widened, coreFixtures: scope.coreFixtures,
    ...(spareMode !== "off" ? { spareQuota: { mode: spareMode, eligible: spareEligible } } : {}),
  };
}

// ── Odds ─────────────────────────────────────────────────────────────────────

/** A FixtureOddsCache row. */
export type OverlayQuote = { oddsJson: FixtureOdds | null; fetchedAt: Date | null; lastAttemptAt: Date | null };

const isFresh = (q: OverlayQuote | undefined, now: Date) =>
  !!q?.fetchedAt && now.getTime() - q.fetchedAt.getTime() <= MC_MAX_QUOTE_AGE_MS;

export type OddsWarmReason = "OUTSIDE_WARMING_WINDOW" | "FRESH" | "FETCH_BACKOFF" | "DUE";
/** Shared execution/diagnostic policy; never fetches or changes backoff. */
export function vipPremiumOddsWarmReason(c: Pick<OverlayCandidate, "kickoff">, q: OverlayQuote | undefined, now: Date): OddsWarmReason {
  if (c.kickoff.getTime() - now.getTime() > VIP_PREMIUM_WARM_WITHIN_MS) return "OUTSIDE_WARMING_WINDOW";
  if (isFresh(q, now)) return "FRESH";
  const failedSinceLastQuote = !!q?.lastAttemptAt && (!q.fetchedAt || q.lastAttemptAt.getTime() > q.fetchedAt.getTime());
  if (failedSinceLastQuote && now.getTime() - q!.lastAttemptAt!.getTime() < VIP_PREMIUM_WARM_RETRY_MS) return "FETCH_BACKOFF";
  return "DUE";
}

export type PaidOddsDiagnostic = {
  fixtureApiId: number; kickoff: string; kickoffDay: string;
  cacheState: "MISSING_CACHE" | "NO_SUCCESSFUL_QUOTE" | "FRESH" | "STALE";
  quoteAgeMinutes: number | null; lastAttemptAgeMinutes: number | null;
  warmReason: OddsWarmReason;
  providerFailure: "NONE" | "NO_BOOKMAKER_PRICES" | "RATE_OR_QUOTA" | "AUTHORIZATION" | "TIMEOUT" | "OTHER";
  marketState: "NO_PAYLOAD" | "INSUFFICIENT_BOOKMAKERS" | "NO_TARGETABLE_MARKET" | "BELOW_MARKET_FLOOR" | "MEETS_MARKET_FLOOR";
  signal: number | null; bookmakers: number | null;
};

/** Cache-only facts, not another qualification gate or provider call. */
export function vipPremiumOddsDiagnostic(c: Pick<OverlayCandidate, "fixtureApiId" | "kickoff">, q: (OverlayQuote & { lastError?: string | null }) | undefined, now: Date): PaidOddsDiagnostic {
  const signal = lopsidednessSignal(q?.oddsJson ?? null);
  const targetBooks = (q?.oddsJson?.markets ?? []).filter(m => m.market === "Match Winner" || m.market === "Double Chance")
    .flatMap(m => m.selections.filter(s => m.market === "Match Winner" ? /^(Home|Away)$/i.test(s.value) : /^(Home\/Draw|Away\/Draw)$/i.test(s.value)).map(s => s.bookmakers));
  const err = q?.lastError ?? "";
  return {
    fixtureApiId: c.fixtureApiId, kickoff: c.kickoff.toISOString(), kickoffDay: lagosDateKey(c.kickoff),
    cacheState: !q ? "MISSING_CACHE" : !q.fetchedAt ? "NO_SUCCESSFUL_QUOTE" : isFresh(q, now) ? "FRESH" : "STALE",
    quoteAgeMinutes: q?.fetchedAt ? Math.round((now.getTime() - q.fetchedAt.getTime()) / 60000) : null,
    lastAttemptAgeMinutes: q?.lastAttemptAt ? Math.round((now.getTime() - q.lastAttemptAt.getTime()) / 60000) : null,
    warmReason: vipPremiumOddsWarmReason(c, q, now),
    // Never include raw provider messages or account details in JobRun.
    providerFailure: !err ? "NONE" : /no bookmaker|no.*prices|no.*odds/i.test(err) ? "NO_BOOKMAKER_PRICES" : /429|quota|rate.limit/i.test(err) ? "RATE_OR_QUOTA" : /401|403|unauthor|forbidden/i.test(err) ? "AUTHORIZATION" : /timeout|timed.out/i.test(err) ? "TIMEOUT" : "OTHER",
    marketState: !q?.oddsJson ? "NO_PAYLOAD" : !signal ? (targetBooks.length > 0 && Math.max(...targetBooks) < MC_MIN_BOOKMAKERS ? "INSUFFICIENT_BOOKMAKERS" : "NO_TARGETABLE_MARKET") : signal.probability < VIP_MARKET_FLOOR ? "BELOW_MARKET_FLOOR" : "MEETS_MARKET_FLOOR",
    signal: signal ? Number(signal.probability.toFixed(2)) : null, bookmakers: signal?.bookmakers ?? null,
  };
}

/**
 * Which candidates this run should price itself, nearest kickoff first, at most
 * `limit` (VIP_PREMIUM_ODDS_WARM_LIMIT).
 *
 * Only what the gate cannot already read: a candidate inside
 * VIP_PREMIUM_WARM_WITHIN_MS of kickoff whose cached quote is missing or older
 * than MC_MAX_QUOTE_AGE_MS, and whose last empty fetch was not within
 * VIP_PREMIUM_WARM_RETRY_MS. The odds workload already re-prices published
 * fixtures hourly inside 24h, so most candidates cost this pass nothing.
 */
export function vipPremiumOddsToWarm(
  candidates: readonly OverlayCandidate[],
  quotes: ReadonlyMap<string, OverlayQuote>,
  now: Date,
  limit = VIP_PREMIUM_ODDS_WARM_LIMIT,
): OverlayCandidate[] {
  const due = candidates.filter(c => vipPremiumOddsWarmReason(c, quotes.get(c.matchKey), now) === "DUE")
    .sort((a, b) => Number(!!a.viaSpareQuota) - Number(!!b.viaSpareQuota) || a.kickoff.getTime() - b.kickoff.getTime() || a.matchKey.localeCompare(b.matchKey));
  // Same warm budget, split today/tomorrow+ so tomorrow banks instead of 0/0.
  const soon = due.filter(c => c.kickoff.getTime() - now.getTime() <= 24 * 3_600_000);
  const later = due.filter(c => c.kickoff.getTime() - now.getTime() > 24 * 3_600_000);
  const laterQuota = Math.floor(Math.max(0, limit) / 2);
  const picked = [...soon.slice(0, Math.max(0, limit) - laterQuota), ...later.slice(0, laterQuota)];
  if (picked.length < limit) for (const c of due) if (!picked.includes(c) && picked.length < limit) picked.push(c);
  return picked;
}

export type VipPremiumTarget = OverlayCandidate & {
  /** The de-vigged probability that made this fixture worth a paid-tier attempt. */
  marketProbability: number;
  market: string;
  selection: string;
  bookmakers: number;
  quoteAgeMs: number;
};

/** NO_QUOTED_MARKET: no targetable market quoted by MC_MIN_BOOKMAKERS or more books (lopsidednessSignal drops thinner ones). */
/** ONLY_TOO_SHORT: something reaches the floor, but every such selection is too short to sell (above PAID_MAX_MARKET_PROBABILITY). */
export type OddsSkipReason = "NO_FRESH_QUOTE" | "NO_QUOTED_MARKET" | "MARKET_BELOW_BAR" | "ONLY_TOO_SHORT" | "KICKOFF_DAY_QUOTA";

/**
 * Why a candidate inside the warm band (kickoff within VIP_PREMIUM_WARM_WITHIN_MS)
 * was not targeted on this run. Diagnostic only: recorded on the pass's JobRun so
 * a lopsided fixture that is never attempted can be explained afterwards
 * (Sprint 09 §5 and the supply-reliability audit could not, because only counts
 * were stored). Never read by any decision.
 */
export type WarmBandSkip = { matchKey: string; kickoff: string; leagueApiId: number; reason: OddsSkipReason; signal: number | null; quoteAgeMinutes: number | null };
/** At most this many warm-band skips are recorded per run, soonest kickoff first. */
export const WARM_BAND_SKIP_RECORD_LIMIT = 20;

export type OddsQualification = {
  /** Diagnostic record of warm-band candidates skipped on this run (WarmBandSkip). */
  warmBandSkips: WarmBandSkip[];
  targets: VipPremiumTarget[];
  /** Candidates with a quote fresh enough for the gate to read. */
  freshlyPriced: number;
  /** ...of which the market prices at or above the VIP bar, at MC_MIN_BOOKMAKERS or more. */
  qualified: number;
  skipped: Partial<Record<OddsSkipReason, number>>;
};

/**
 * Candidates the market already puts in paid-tier territory, strongest market
 * first, at most `limit`.
 *
 * The same pre-checks the gate will make, so no model call is spent on a
 * fixture that cannot pass: a fresh quote (MC_MAX_QUOTE_AGE_MS), and a
 * headline favourite quoted by at least MC_MIN_BOOKMAKERS books at or above
 * the VIP bar.
 */
export function qualifyVipPremiumTargets(
  candidates: readonly OverlayCandidate[],
  quotes: ReadonlyMap<string, OverlayQuote>,
  now: Date,
  limit: number,
  /** Attempts already spent per kickoff day (attemptsByKickoffDay) and the per-day quota. Absent: no per-day limit. */
  kickoffDayQuota?: { used: ReadonlyMap<string, number>; quota: number; byDay?: ReadonlyMap<string, number> },
  /** Spare slots per kickoff day (spareQuotaSlotsByDay): the most viaSpareQuota targets a day may take. */
  spareSlots?: ReadonlyMap<string, number>,
): OddsQualification {
  const skipped: OddsQualification["skipped"] = {};
  const warmBand: WarmBandSkip[] = [];
  let current: { c: OverlayCandidate; q: OverlayQuote | undefined; signal: number | null } | null = null;
  const skip = (r: OddsSkipReason) => {
    skipped[r] = (skipped[r] ?? 0) + 1;
    if (current && current.c.kickoff.getTime() - now.getTime() <= VIP_PREMIUM_WARM_WITHIN_MS) {
      const at = current.q?.fetchedAt;
      warmBand.push({ matchKey: current.c.matchKey, kickoff: current.c.kickoff.toISOString(), leagueApiId: current.c.leagueApiId, reason: r, signal: current.signal,
        quoteAgeMinutes: at ? Math.round((now.getTime() - at.getTime()) / 60_000) : null });
    }
  };
  let freshlyPriced = 0;
  const qualified: VipPremiumTarget[] = [];
  const spareTaken = new Map<string, number>();
  for (const c of candidates) {
    const q = quotes.get(c.matchKey);
    current = { c, q, signal: null };
    if (!isFresh(q, now)) { skip("NO_FRESH_QUOTE"); continue; }
    freshlyPriced++;
    // A SELLABLE selection (75-87%) in any market the gate can confirm, not just
    // the strongest match-winner side (sellableSignal, owner decision 30 Nov 2026).
    const sig = sellableSignal(q!.oddsJson, VIP_MARKET_FLOOR, PAID_MAX_MARKET_PROBABILITY);
    const best = sig.sellable;
    current.signal = best ? Number(best.probability.toFixed(1)) : null;
    if (!best) {
      skip(sig.strongest == null ? "NO_QUOTED_MARKET" : sig.strongest < VIP_MARKET_FLOOR ? "MARKET_BELOW_BAR" : "ONLY_TOO_SHORT");
      continue;
    }
    if (kickoffDayQuota && (kickoffDayQuota.used.get(lagosDateKey(c.kickoff)) ?? 0) >= (kickoffDayQuota.byDay?.get(lagosDateKey(c.kickoff)) ?? kickoffDayQuota.quota)) { skip("KICKOFF_DAY_QUOTA"); continue; }
    if (c.viaSpareQuota) {
      const day = lagosDateKey(c.kickoff);
      if ((spareTaken.get(day) ?? 0) >= (spareSlots?.get(day) ?? 0)) { skip("KICKOFF_DAY_QUOTA"); continue; }
      spareTaken.set(day, (spareTaken.get(day) ?? 0) + 1);
    }
    qualified.push({
      ...c,
      marketProbability: best.probability,
      market: best.market,
      selection: best.value,
      bookmakers: best.bookmakers,
      quoteAgeMs: now.getTime() - q!.fetchedAt!.getTime(),
    });
  }
  // The soonest kickoff DAY first, so today's fixtures are attempted before
  // tomorrow's take the slots (see attemptKickoffDay). Within a day, strongest
  // market conviction first: the market's own confidence is the thing being
  // bought. League priority, then kickoff, break ties.
  qualified.sort(
    (a, b) =>
      lagosDateKey(a.kickoff).localeCompare(lagosDateKey(b.kickoff)) ||
      b.marketProbability - a.marketProbability ||
      leaguePriorityRank(a.leagueApiId) - leaguePriorityRank(b.leagueApiId) ||
      a.kickoff.getTime() - b.kickoff.getTime() ||
      a.matchKey.localeCompare(b.matchKey),
  );
  warmBand.sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.matchKey.localeCompare(b.matchKey));
  return { targets: qualified.slice(0, Math.max(0, limit)), freshlyPriced, qualified: qualified.length, skipped, warmBandSkips: warmBand.slice(0, WARM_BAND_SKIP_RECORD_LIMIT) };
}

// ── Spare kickoff-day quota (VIP/Premium Sprint 09) ────────────────────────

/**
 * PAID_SPARE_QUOTA_WIDENING: off | shadow | on (default since 21 Dec 2026).
 *
 * THE GAP IT CLOSES. Thin-day widening (paidScopeFor) asks one question for the
 * whole 12-48h window: are there fewer than PAID_THIN_CORE_MIN covered core
 * fixtures? A day with 4-6 core fixtures is therefore "healthy", so its
 * widened-scope fixtures (Eredivisie, Primeira Liga, Nations League...) are
 * never looked at, even when those few core fixtures use 1-2 of the day's 8
 * attempts. Over 15 Oct - 14 Nov 2026 that happened on 5 kickoff days
 * (19, 23, 30 Oct; 2, 6 Nov: 0-3 VIP picks each): 13 attempts the day's own
 * core fixtures could never have used, with 21 widened fixtures the closing
 * market put at 75%+ left out (scripts/measure-paid-opportunity.ts, section I).
 * Dedicated picks from widened-scope competitions have settled 16-3 (84.2%,
 * n=20) against core's 70-14 (83.3%, n=87) since the paid-tier cutover.
 *
 * WHAT IT DOES. Only quota the day's core fixtures can never use is offered:
 * one slot is reserved for EVERY core fixture of that day still attemptable
 * (not attempted, kickoff more than GENERATE_FROM_HOURS away), whether or not
 * the market will ever qualify it. Nothing about the bar changes: the same
 * fresh quote, books, market floor, model floors, gap, auto-publish checks and
 * daily spend cap apply, and the competitions are the ones the pass already
 * targets on thin days (PAID_WIDENED_LEAGUE_IDS).
 *
 * shadow  (default) live decisions unchanged; each run records which widened
 *         fixtures would have been eligible and which the CACHED quote would
 *         qualify. No odds call, no model call.
 * on      those fixtures become targets (in-scope candidates are warmed first).
 * off     nothing computed.
 */
export type SpareQuotaMode = "off" | "shadow" | "on";

/** Spare slots of a Lagos day are offered only once its end is this close. See planVipPremiumCandidates. */
export const SPARE_QUOTA_DAY_END_LEAD_MS = 30 * 3_600_000;

/** End of the Lagos (UTC+1, no DST) calendar day a kickoff falls on, in ms. */
export function lagosDayEnd(kickoff: Date): number {
  return Date.parse(`${lagosDateKey(kickoff)}T23:00:00.000Z`);
}

export function spareQuotaWideningMode(env: Record<string, string | undefined> = process.env): SpareQuotaMode {
  // Default ON since the dry-day fix (21 Dec 2026, owner decision): shadow
  // observation is complete and the rule only ever spends quota the day's own
  // core fixtures cannot use, behind the identical gate. With widened scope
  // always eligible this is now mostly a backstop; PAID_SPARE_QUOTA_WIDENING=
  // shadow|off restores observation/off with no deploy.
  const v = (env.PAID_SPARE_QUOTA_WIDENING ?? "").trim().toLowerCase();
  return v === "shadow" || v === "off" ? v : "on";
}

/**
 * Spare slots per kickoff day: the quota left after this pass's attempts AND
 * one reserved slot per core fixture of the day that could still be
 * attempted. Pure. Days with no spare slot are omitted.
 */
export function spareQuotaSlotsByDay(input: {
  days: Iterable<string>;
  /** Ledger rows of core competitions on and around those days (ABANDONED rows are ignored). */
  coreLedger: ReadonlyArray<{ fixtureApiId: number | null; leagueApiId: number | null; kickoff: Date; status: string }>;
  attempted: ReadonlySet<number>;
  used: ReadonlyMap<string, number>;
  quota: number;
  now: Date;
}): Map<string, number> {
  const reserved = new Map<string, number>();
  const earliest = input.now.getTime() + paidMinLeadHours() * 3_600_000;
  // One reservation per real fixture: a rescheduled fixture can hold two ledger
  // rows (matchKey carries the UTC day) under one provider id. The later
  // kickoff wins; rows without an id are each reserved (conservative).
  const latest = new Map<number, number>();
  const counted = new Set<number>();
  for (const r of input.coreLedger) if (r.fixtureApiId != null) latest.set(r.fixtureApiId, Math.max(latest.get(r.fixtureApiId) ?? 0, r.kickoff.getTime()));
  for (const r of input.coreLedger) {
    if (!PAID_CORE_LEAGUE_IDS.includes(r.leagueApiId ?? -1) || r.status === "ABANDONED") continue;
    if (r.kickoff.getTime() < earliest) continue; // can no longer be attempted
    if (r.fixtureApiId != null && input.attempted.has(r.fixtureApiId)) continue; // already counted in `used`
    if (r.fixtureApiId != null) {
      if (latest.get(r.fixtureApiId) !== r.kickoff.getTime() || counted.has(r.fixtureApiId)) continue; // superseded or repeated row
      counted.add(r.fixtureApiId);
    }
    const d = lagosDateKey(r.kickoff);
    reserved.set(d, (reserved.get(d) ?? 0) + 1);
  }
  const out = new Map<string, number>();
  for (const d of new Set(input.days)) {
    const spare = input.quota - (input.used.get(d) ?? 0) - (reserved.get(d) ?? 0);
    if (spare > 0) out.set(d, spare);
  }
  return out;
}

// ── Ordinary picks as a fallback ─────────────────────────────────────────────

/**
 * Fixtures whose paid slot still belongs to the dedicated pass, so ordinary
 * curation must not fill it yet. Pure.
 *
 * An ordinary pick in VIP/PREMIUM is a pick a free reader can also see. That
 * overlap is allowed only as a FALLBACK: once the dedicated pass has had its
 * chance at the fixture and found no distinct, lower-risk pick worth carrying.
 * Until then the slot waits. A fixture is still the pass's when it is in the
 * paid core and either
 *
 *   - it has not been attempted and is still more than GENERATE_FROM_HOURS
 *     from kickoff; or
 *   - a dedicated draft for it is still in review (held for a fresh quote, or
 *     promoted and waiting to publish) and kickoff is more than
 *     SAME_DAY_GENERATE_FROM_HOURS away.
 *
 * The release point deliberately stays at GENERATE_FROM_HOURS even though
 * the dedicated pass may now attempt inside it (paidMinLeadHours, 3h):
 * holding the ordinary fallback until 3h would leave the paid feed empty
 * all day on fixtures the market never qualifies for an attempt. Inside
 * 12h ordinary curation fills the slot, and a late dedicated attempt can
 * still run — if it promotes, the gate removes the ordinary paid tag.
 *
 * After that — attempted with nothing promoted, or inside the release
 * point — ordinary curation may fill the slot under its own floors.
 */
export function fixturesAwaitingDedicated(input: {
  rows: ReadonlyArray<{ id: string; leagueApiId: number | null; kickoff: Date | null; fixtureApiId: number | null; homeTeamApiId: number | null; awayTeamApiId: number | null }>;
  attemptedFixtureApiIds: ReadonlySet<number>;
  /** paidFixtureKey()s with a dedicated draft still in review. */
  openDraftKeys: ReadonlySet<string>;
  now: Date;
}): Set<string> {
  const awaiting = new Set<string>();
  for (const r of input.rows) {
    if (!r.kickoff || !PAID_CORE_LEAGUE_IDS.includes(r.leagueApiId ?? -1)) continue;
    const key = paidFixtureKey(r);
    const untilKickoff = r.kickoff.getTime() - input.now.getTime();
    const attempted = r.fixtureApiId != null && input.attemptedFixtureApiIds.has(r.fixtureApiId);
    if (!attempted && untilKickoff > GENERATE_FROM_HOURS * 3_600_000) awaiting.add(key);
    else if (input.openDraftKeys.has(key) && untilKickoff > SAME_DAY_GENERATE_FROM_HOURS * 3_600_000) awaiting.add(key);
  }
  return awaiting;
}

// ── Distinct picks ───────────────────────────────────────────────────────────

const stable = (v: unknown): string =>
  v && typeof v === "object" && !Array.isArray(v)
    ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`
    : JSON.stringify(v ?? null);

/** The same bet: same market type and the same structured selection (key order ignored). Pure. */
export function sameSelection(
  a: { marketType: string; selection: unknown },
  b: { marketType: string; selection: unknown },
): boolean {
  return a.marketType === b.marketType && stable(a.selection) === stable(b.selection);
}

/**
 * Does this paid draft repeat a selection another row on its fixture already
 * carries? A paid pick is its own pick: it never re-sells a selection a reader
 * can already see in a free feed, a Banker or inside a free double. Dedicated
 * paid rows are ignored here; one-paid-pick-per-fixture handles those.
 */
export function repeatsExistingPick(
  draft: { id: string; marketType: string; selection: unknown },
  onFixture: ReadonlyArray<{ id: string; provenance: string | null; marketType: string; selection: unknown }>,
): boolean {
  return onFixture.some((r) => r.id !== draft.id && !isDedicatedPaid(r.provenance) && sameSelection(r, draft));
}

// ── Tiering ──────────────────────────────────────────────────────────────────

/**
 * A paid pick must still be worth backing: its fair odds (100 / the de-vigged
 * market probability) must be at least this. 1.15 fair is a bookmaker price of
 * about 1.10 after the margin. Above ~87% the market calls it a near-formality —
 * double chance on an overwhelming favourite at 1.03 — and selling that as a
 * paid pick would be safety with nothing in it for the subscriber.
 *
 * It narrows the tiers to a band: VIP 75–87% market, PREMIUM 80–87%. A fixture
 * whose only confirmable selections are shorter than this gets no dedicated
 * pick, which is exactly the case where an ordinary pick may stand in for it
 * (see the fallback rule in geniusCuration.ts).
 */
export const PAID_MIN_FAIR_ODDS = 1.15;
export const PAID_MAX_MARKET_PROBABILITY = 100 / PAID_MIN_FAIR_ODDS;

/** True when the market prices this selection too short to carry as a paid pick. */
export function tooShortForPaid(marketProbability: number | null | undefined): boolean {
  return (marketProbability ?? 0) > PAID_MAX_MARKET_PROBABILITY;
}

export type PaidTier = "VIP" | "PREMIUM";

/**
 * The tier a market-confirmed draft earns, or null.
 *
 * The market-confirmation gate (evaluateMarketConfirmed) is unchanged and
 * already requires model confidence >= MC_MIN_MODEL_CONFIDENCE (75, VIP's
 * floor) and market >= 75. PREMIUM additionally needs the market at
 * PREMIUM_MARKET_FLOOR (80), as before, AND the pick at PREMIUM's own
 * confidence floor (80): every PREMIUM pick meets PREMIUM's floor, whichever
 * path it came by. A market-80 pick at 77 confidence is a VIP pick.
 */
export function paidTierFor(
  verdict: { confirmed: boolean; marketProbability?: number | null },
  confidence: number,
  /** Recorded model identity for provider calibration; absent = raw floors. */
  model?: string | null,
): PaidTier | null {
  const calibrated = calibratedPaidConfidence(confidence, model);
  if (!verdict.confirmed || calibrated < VIP_CONFIDENCE_FLOOR || calibrated < MC_MIN_MODEL_CONFIDENCE) return null;
  if (tooShortForPaid(verdict.marketProbability)) return null;
  return (verdict.marketProbability ?? 0) >= PREMIUM_MARKET_FLOOR && calibrated >= PREMIUM_CONFIDENCE_FLOOR ? "PREMIUM" : "VIP";
}

/**
 * Gate rejections that say nothing final about the pick: the quote was missing
 * or stale when the gate read it. Drafts rejected only for these stay in review
 * and are re-judged on the next run. Every other rejection is final.
 */
export const RETRYABLE_GATE_REASONS = ["NO_ODDS", "STALE_QUOTE"] as const;

// ── Automatic publication ────────────────────────────────────────────────────

/**
 * Why a dedicated paid pick may NOT be published without a human. Every one is
 * re-checked at publish time against the row as persisted, the fixture as it
 * stands and the quote in the cache now — nothing is taken on trust from the
 * gate that promoted it.
 */
export type PaidPublishBlock =
  | "MATCH_FULL" // a free-tagged row would be the match's third free pick (src/lib/freeSingleCap.ts)
  | "NOT_DEDICATED_PAID" // provenance is not VIP_GENERATED / PREMIUM_GENERATED
  | "NOT_PAID_PASS_JOB" // its AIJob did not carry the VIP_PREMIUM intent
  | "NOT_PENDING_REVIEW"
  | "REWRITTEN" // a human asked for another draft, so a human publishes it
  | "COMBO"
  | "HIDDEN_LEG"
  | "NOT_ORDINARY_COVERED"
  | "OUT_OF_SCOPE"
  | "NO_MATCH_CONTEXT"
  | "NOT_TAGGED_VIP"
  | "GATE_FAILED" // the market-confirmation gate (quote, books, gap, floors) fails now
  | "BELOW_VIP_FLOOR"
  | "PREMIUM_NOT_EARNED" // tagged PREMIUM without model >= 80 AND market >= 80
  | "CONFLICTING_DEDICATED_PICK" // another live dedicated paid row is on the fixture
  | "REPEATS_EXISTING_PICK" // the same selection is already live on the fixture as a non-paid pick
  | "OVER_DAILY_QUOTA"
  | "KICKED_OFF" // the match started before publication could complete
  | "CONCURRENT_OR_STALE_PUBLISH" // another worker claimed the row or the draft changed
  | "INVALID_PUBLICATION_EVIDENCE" // the atomic boundary rejected the quote snapshot
  | "TOO_CLOSE_TO_KICKOFF"; // under PAID_MIN_PUBLISH_LEAD_MS to kickoff

export type PaidPublishRow = {
  provenance: string | null;
  /** The intent recorded on the row's own AIJob. */
  intent: string | null;
  status: string;
  rewriteCount: number;
  marketType: string;
  confidence: number;
  /** Recorded model identity (AIJob.model) for provider calibration. Optional: absent = raw floors. */
  model?: string | null;
  contextComplete: boolean;
  leagueApiId: number | null;
  categories: string[];
};

export type PaidPublishFixture = {
  /** The fixture's ledger row is SUCCEEDED and it holds at least one live ordinary row. */
  ordinaryCovered: boolean;
  /** Another live (not archived) dedicated paid row exists on the fixture. */
  conflictingDedicated: boolean;
  /** A live non-paid row on the fixture already carries this exact selection. */
  repeatsExisting: boolean;
  /** This row's attempt was within VIP_PREMIUM_DAILY_QUOTA for its Lagos day. */
  withinDailyQuota: boolean;
};

/**
 * May this dedicated paid pick go public with no reviewer?
 *
 * Only a row the overlay generated and the gate promoted, still in review and
 * never rewritten, a single (never a double or a hidden leg), in the paid
 * competitions, generated with live match data on a fixture ordinary
 * generation covered, whose market-confirmation verdict — recomputed now —
 * passes, at VIP's floors (75/75) and, if tagged PREMIUM, at PREMIUM's
 * (model 80 AND market 80), with no other dedicated pick on the fixture, inside
 * the daily quota. Ordinary rows fail NOT_DEDICATED_PAID and NOT_PAID_PASS_JOB,
 * so ordinary generation can never reach publication through this.
 */
export function paidAutoPublishVerdict(
  row: PaidPublishRow,
  verdict: { confirmed: boolean; marketProbability?: number | null; calibratedConfidence?: number; gapPP?: number | null; bookmakers?: number | null },
  fixture: PaidPublishFixture,
): { publish: boolean; blocks: PaidPublishBlock[] } {
  const blocks: PaidPublishBlock[] = [];
  if (!(DEDICATED_GENERATED_PROVENANCES as readonly string[]).includes(row.provenance ?? "")) blocks.push("NOT_DEDICATED_PAID");
  if (row.intent !== VIP_PREMIUM_INTENT) blocks.push("NOT_PAID_PASS_JOB");
  if (row.status !== "PENDING_REVIEW") blocks.push("NOT_PENDING_REVIEW");
  if (row.rewriteCount > 0) blocks.push("REWRITTEN");
  if (row.marketType === "SAME_GAME_DOUBLE") blocks.push("COMBO");
  if (row.marketType !== "SAME_GAME_DOUBLE" && row.categories.includes("SAME_GAME_DOUBLE")) blocks.push("HIDDEN_LEG");
  if (!fixture.ordinaryCovered) blocks.push("NOT_ORDINARY_COVERED");
  // The widest scope the pass can ever target. Whether THIS day was thin is a
  // targeting decision, already taken; a pick generated on a thin day is not
  // un-published because the core filled up before its publish ran.
  if (!PAID_WIDEST_LEAGUE_IDS.includes(row.leagueApiId ?? -1)) blocks.push("OUT_OF_SCOPE");
  if (!row.contextComplete) blocks.push("NO_MATCH_CONTEXT");
  // Platinum is Premium-only, so either paid tag satisfies the tag check.
  if (!row.categories.includes("VIP") && !row.categories.includes("PREMIUM")) blocks.push("NOT_TAGGED_VIP");
  const tier = paidTierFor(verdict, row.confidence, row.model);
  if (!verdict.confirmed) blocks.push("GATE_FAILED");
  else if (!tier) blocks.push("BELOW_VIP_FLOOR");
  // Metals: Gold/Silver/Bronze legitimately carry the PREMIUM tag (Premium
  // includes VIP access, sectioned by metal). Only a Platinum claim — a
  // PREMIUM tag with no VIP tag — must earn the Platinum band.
  const metal = paidMetalsEnabled() && verdict.confirmed
    ? assessMetal({ calibratedConfidence: verdict.calibratedConfidence ?? row.confidence, marketProbability: verdict.marketProbability ?? null, gapPP: verdict.gapPP ?? null, bookmakers: verdict.bookmakers ?? null, gateConfirmed: true })?.metal
    : null;
  if (row.categories.includes("PREMIUM") && tier !== "PREMIUM" && !(metal && metal !== "PLATINUM" && row.categories.includes("VIP"))) blocks.push("PREMIUM_NOT_EARNED");
  if (metal === "PLATINUM" && row.categories.includes("VIP") && !row.categories.includes("PREMIUM")) blocks.push("PREMIUM_NOT_EARNED");
  if (fixture.conflictingDedicated) blocks.push("CONFLICTING_DEDICATED_PICK");
  if (fixture.repeatsExisting) blocks.push("REPEATS_EXISTING_PICK");
  if (!fixture.withinDailyQuota) blocks.push("OVER_DAILY_QUOTA");
  return { publish: blocks.length === 0, blocks };
}

/**
 * The fixture facts paidAutoPublishVerdict needs, from the live (not archived)
 * rows on the fixture and its ledger status. Pure. Goals rows and dedicated
 * rows are not ordinary coverage.
 */
export function paidPublishFixture(
  self: { id: string; marketType: string; selection: unknown },
  ledgerStatus: string | null,
  rows: ReadonlyArray<{ id: string; provenance: string | null; marketType: string; selection: unknown; status?: string; earlyLane?: boolean }>,
  withinDailyQuota: boolean,
): PaidPublishFixture {
  const others = rows.filter((r) => r.id !== self.id);
  return {
    ordinaryCovered: ledgerStatus === "SUCCEEDED" && others.some((r) => r.provenance !== GOALS_GENERATED_PROVENANCE && !isDedicatedPaid(r.provenance)),
    // Metals: a second dedicated pick on the fixture conflicts only inside
    // the same market family (win + double-chance twin). A result pick and
    // a goals pick are two opinions subscribers can both use.
    conflictingDedicated: others.some((r) => isDedicatedPaid(r.provenance)), // one pick per game in paid slate
    repeatsExisting: repeatsExistingPick(self, paidRepeatRows(others.map((r) => ({ ...r, status: r.status ?? "PUBLISHED" })))),
    withinDailyQuota,
  };
}

/**
 * No pick is added to a paid feed, or auto-published into one, less than this
 * before kickoff. A pick a subscriber receives as the match starts cannot be
 * acted on, and one added after kickoff would enter the record with part of
 * the match already played. Ordinary curation runs with settlement every three
 * hours over the whole Lagos day and used to add tags with no kickoff check at
 * all; dedicated picks are published a median 24h ahead, so this rarely binds
 * for them.
 */
export const PAID_MIN_PUBLISH_LEAD_MS = 60 * 60_000;

/** Provenances only this pass stamps (MARKET_CONFIRMED is the retired pass's, never auto-published). */
export const DEDICATED_GENERATED_PROVENANCES = PAID_ONLY_PROVENANCES;

/** The VIP_PREMIUM-intent fields of a stored AIJob prompt, or null for any other job. */
export function readVipPremiumAttempt(prompt: string, createdAt: Date): OverlayAttempt | null {
  try {
    const p = JSON.parse(prompt);
    if (p?.intent !== VIP_PREMIUM_INTENT) return null;
    const kickoff = typeof p.kickoff === "string" && !Number.isNaN(new Date(p.kickoff).getTime()) ? new Date(p.kickoff) : null;
    return { fixtureApiId: typeof p.fixtureApiId === "number" ? p.fixtureApiId : null, createdAt, kickoff };
  } catch {
    return null;
  }
}
