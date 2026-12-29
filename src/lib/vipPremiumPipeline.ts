import { experimentalDays, quotaExperimentConfig, PAID_BASE_DAILY_ATTEMPTS, PAID_DAILY_SPEND_CAP, paidDailyAttempts, paidDailySpendCap } from "@/lib/vipQuotaExperiment";
import { isFreeSingleCapError } from "@/lib/freeSingleCap";
import { paidFixtureReadiness, summarisePaidOdds } from "@/lib/vipPremiumReadiness";
import { reliabilityControls } from "@/lib/reliabilitySnapshot";
import { recordReliability } from "@/lib/reliabilityStore";
import { captureReliabilityPrice } from "@/lib/reliabilityPrice";
import { prisma } from "@/lib/prisma";
import { shadowQualityRecord } from "@/lib/paidCandidateQuality";
import { paidQualityPolicyMode } from "@/lib/paidQualityPolicy";
import { auditPaidSelectionConcentration } from "@/lib/paidShadowIntegrity";
import { lagosDateKey, lagosTodayBounds } from "@/lib/lagosDate";
import { publishPaidPredictionAtomically, KickoffPassedError, PaidPublicationEvidenceError, setPredictionCategories } from "@/lib/predictions";
import { findSelection, toBookmakerSelection, type FixtureOdds } from "@/lib/odds";
import type { Selection } from "@/lib/markets";

import {
  devigProbability,
  evaluateMarketConfirmed,
  compareMarketConfirmed,
  type MarketConfirmedVerdict,
} from "@/lib/marketConfirmed";
import { matchKey } from "@/lib/slug";
import { EARLY_FREE_GENERATION_INTENT } from "@/lib/ai/generationRisk";
import { isPaidOnlyProvenance, PAID_REVIEW_PROVENANCE } from "@/lib/paidOnly";
import { collectPaidNearMisses, type NearMissQueueResult } from "@/lib/paidNearMissQueue";
import { assessMetal, categoriesForMetal, metalConfig, paidMetalsEnabled, selectFixtureSurvivors, type PaidMetal } from "@/lib/paidMetals";
import { assessPaidCuration, pickPrice, usableCurationQuote } from "@/lib/paidSelection";
import { calibratedPaidConfidence } from "@/lib/paidConfidenceCalibration";
import { applyCalibration, providerOf, type CalibrationArtifact } from "@/lib/calibration";
import { assessValue, combinePaidDecisions, summarisePaidAssessments, type PaidCandidateAssessment } from "@/lib/paidValue";
import { calibrationArtifact, effectivePaidSelection, paidValueMinEvLower } from "@/lib/paidSelectionMode";
import {
  DEDICATED_PAID_PROVENANCES,
  PAID_TIER_CATEGORIES,
  PREMIUM_CONFIDENCE_FLOOR,
  VIP_CONFIDENCE_FLOOR,
  VIP_ROUTE_PROVENANCE,
  PREMIUM_GENERATED_PROVENANCE,
  VIP_GENERATED_PROVENANCE,
  isLegacyPaidTierDay,
  paidFixtureKey,
} from "@/lib/geniusCuration";
import {
  RETRYABLE_GATE_REASONS,
  VIP_PREMIUM_BACKOFF_LOCK_PREFIX,
  VIP_PREMIUM_INTENT,
  VIP_PREMIUM_RETRY_BACKOFF_MS,
  paidAutoPublishVerdict,
  paidPublishFixture,
  fixturesAwaitingDedicated,
  paidTierFor,
  planVipPremiumCandidates,
  repeatsExistingPick,
  qualifyVipPremiumTargets,
  readVipPremiumAttempt,
  attemptKickoffDay,
  attemptsByKickoffDay,
  PAID_MIN_PUBLISH_LEAD_MS,
  paidCurationWidened,
  PAID_WIDENED_LEAGUE_IDS,
  PAID_MAX_MARKET_PROBABILITY,
  PREMIUM_MARKET_FLOOR,
  VIP_MARKET_FLOOR,
  vipPremiumOddsToWarm,
  vipPremiumOddsDiagnostic,
  paidRepeatRows,
  spareQuotaSlotsByDay,
  spareQuotaWideningMode,
  paidLookaheadHours,
  paidMinLeadHours,
  PAID_CORE_LEAGUE_IDS,
  type SpareQuotaMode,
  type OddsSkipReason,
  type OverlayAttempt,
  type OverlayQuote,
  type OverlaySkipReason,
  type PaidPublishBlock,
  type PaidTier,
  type VipPremiumTarget,
  type WarmBandSkip,
} from "@/lib/vipPremiumOverlay";

export {
  VIP_PREMIUM_INTENT,
  VIP_MARKET_FLOOR,
  PREMIUM_MARKET_FLOOR,
  VIP_PREMIUM_ODDS_WARM_LIMIT,
  VIP_PREMIUM_RUN_LIMIT,
  VIP_PREMIUM_RUN_LIMIT_MAX,
  PAID_MIN_PUBLISH_LEAD_MS,
  type PaidTier,
  type VipPremiumTarget,
} from "@/lib/vipPremiumOverlay";

/**
 * The dedicated VIP/PREMIUM pass: market-first targeting, one generation, two
 * bars — database side. The rules are in src/lib/vipPremiumOverlay.ts.
 *
 * WHAT IT REPLACED, AND WHY. marketConfirmedPipeline.ts was already a
 * dedicated VIP/PREMIUM pass, and it was measured rather than assumed to be
 * broken: 82 jobs on 22 days, 168 drafts, 3 promotions (1.8%). Not one draft
 * had a fresh quote when the gate read it, and 60.7% fell below the model floor
 * because it took whatever ordinary discovery offered. This pass inverts both:
 * a fixture is generated for BECAUSE the market already prices it into
 * qualifying territory, so a fresh quote exists by construction.
 *
 * WHAT CHANGED SINCE (2026-09). It targeted PENDING ledger rows and so had to
 * beat ordinary generation to each fixture. It never did: 0 model calls in 871
 * scheduled runs over 19–28 Sep. It is now an OVERLAY on fixtures ordinary generation has
 * already covered, like the Goals pass — see the note at the top of
 * vipPremiumOverlay.ts. It reads the GenerationAttempt ledger but NEVER writes
 * it; its attempt record is the VIP_PREMIUM-intent AIJob, plus an AppLock
 * backoff when a run throws before one is written.
 *
 * WHAT IT DOES NOT DO — deliberately. It does not use a different prompt. The
 * original tier-keyed calibration told VIP/PREMIUM to be "more safer", and on
 * fixtures the book made the favourite 65%+, VIP-tier drafts took the straight
 * winner 35.7% of the time against GENIUS-tier's 72.7% (see the note on
 * tieredCalibrationBlock in ai/analysis.ts). A stricter paid-tier prompt
 * produces over-hedging, and hedges are where this gate fails. The market mix
 * corrects itself through candidate selection instead: margin calibration
 * already routes a lopsided fixture to MATCH_WINNER, and targeting selects
 * lopsided fixtures.
 *
 * ADDITIVE. Ordinary curation keeps filling VIP and PREMIUM, above their floors
 * only. A day on which nothing qualifies is a normal day, not a failure.
 */

/**
 * Dedicated generation attempts per day.
 *
 * Counted as ATTEMPTS, not survivors: a draft that then fails the gate has
 * still spent api-football budget, a model call and real money, and counting
 * only successes would let a bad day retry without limit.
 *
 * Raised to 16 on 26 Nov 2026 (PAID_BASE_DAILY_ATTEMPTS). Raised from 6 to 8 (Oct 2026). 6 was sized against the measured candidate
 * supply (~6.4 paid-tier-eligible fixtures a day over 31 days; modelled yield
 * 1.65 VIP and 1.00 PREMIUM picks a day). The recorded attempt-to-promotion
 * ratio then showed the cap was what bound: over 4-6 Oct the pass used 5 of
 * its 6 attempts every day, and 17 of 30 gate rejections were the model below
 * its floor, a draft the next attempt could have replaced. Two more attempts a
 * day cost two model calls and their api-football fetches. The tier floors are
 * unchanged. scripts/measure-vip-premium.ts reports whether the extra attempts
 * convert.
 */
export const VIP_PREMIUM_DAILY_QUOTA = paidDailyAttempts(); // metals default 32, PAID_METALS=off restores 16

/**
 * Model calls the pass may make in one Lagos calendar day, whatever days their
 * fixtures kick off on.
 *
 * VIP_PREMIUM_DAILY_QUOTA is now counted per KICKOFF day (attemptKickoffDay in
 * vipPremiumOverlay.ts), so two days' fixtures could in principle both be
 * attempted on one calendar day. This bounds that burst. In steady state each
 * kickoff day still costs at most eight calls, so the daily spend averages what
 * it did; 12 only lets a day catch up after a quiet one.
 */
export const VIP_PREMIUM_DAILY_SPEND_CAP = paidDailySpendCap(); // metals default 48, off restores 24

/**
 * NOT tightened, on purpose. Agreement is non-monotonic against outcome in the
 * measured data — 0-5pp strikes 72.1% (n=43) while 5-10pp strikes 88.0%
 * (n=25) — so the gap is not the discriminator and narrowing it would trade
 * yield for noise. MC_MAX_GAP_PP stays where it is; this constant exists only
 * to make that decision legible rather than accidental.
 */
export const VIP_PREMIUM_MAX_GAP_PP_UNCHANGED = true;

function intentOf(promptJson: string): string | null {
  try {
    return JSON.parse(promptJson)?.intent ?? null;
  } catch {
    return null;
  }
}

export async function vipPremiumGeneratedToday(now: Date = new Date()): Promise<number> {
  const { start, end } = lagosTodayBounds(now);
  const jobs = await prisma.aIJob.findMany({
    where: { createdAt: { gte: start, lt: end } },
    select: { prompt: true },
  });
  return jobs.filter((j) => intentOf(j.prompt) === VIP_PREMIUM_INTENT).length;
}

/**
 * Remaining quota for a KNOWN count, and whether that count exhausts the day.
 *
 * Pure, and separated from the counting query on purpose: the quota rule is
 * fixed arithmetic that must hold for every input, while "how many did we
 * generate today" is whatever production happens to have done since midnight
 * in Lagos. Both call sites go through these, so the stand-down decision is the
 * same comparison everywhere.
 */
export function vipPremiumQuotaFrom(generatedToday: number): number {
  return Math.max(0, paidDailyAttempts() - generatedToday);
}

export function vipPremiumQuotaExhausted(generatedToday: number): boolean {
  return vipPremiumQuotaFrom(generatedToday) <= 0;
}

/** Calls left today under VIP_PREMIUM_DAILY_SPEND_CAP for a known count. Pure. */
export function vipPremiumSpendFrom(generatedToday: number): number {
  return Math.max(0, paidDailySpendCap() - generatedToday);
}

/**
 * What the generation route stands down on: model calls left today under the
 * spend cap. The per-kickoff-day quota is applied when targets are chosen
 * (selectVipPremiumTargets) and again at publication.
 */
export async function vipPremiumQuotaRemaining(now: Date = new Date()): Promise<number> {
  let generated = await vipPremiumGeneratedToday(now);
  if (process.env.VIP_QUOTA_EXPERIMENT === "on") {
    const { start, end } = lagosTodayBounds(now);
    const [reservations, jobs] = await Promise.all([
      prisma.paidQuotaAttempt.findMany({ where: { createdAt: { gte: start, lt: end } } }),
      prisma.aIJob.findMany({ where: { createdAt: { gte: start, lt: end }, prompt: { contains: '"intent":"VIP_PREMIUM"' } }, select: { prompt: true } }),
    ]);
    const ids = new Set(jobs.map(j => { try { return JSON.parse(j.prompt).fixtureApiId; } catch { return null; } }));
    generated += reservations.filter(r => !ids.has(r.fixtureApiId)).length;
  }
  return vipPremiumSpendFrom(generated);
}

// ── Targeting ────────────────────────────────────────────────────────────────

/** Far enough back to cover every fixture the 48h window can still reach. */
const ATTEMPT_LOOKBACK_MS = 4 * 24 * 3_600_000;

/** VIP_PREMIUM-intent AIJobs in the lookback — the pass's attempt record. */
export async function loadVipPremiumAttempts(now: Date = new Date()): Promise<OverlayAttempt[]> {
  const jobs = await prisma.aIJob.findMany({
    // Narrowed in SQL on the literal JSON.stringify writes; readVipPremiumAttempt
    // then parses properly, so a false match costs nothing but a parse.
    where: { createdAt: { gte: new Date(now.getTime() - ATTEMPT_LOOKBACK_MS) }, prompt: { contains: `"intent":"${VIP_PREMIUM_INTENT}"` } },
    select: { prompt: true, createdAt: true },
  });
  const attempts = jobs.map((j) => readVipPremiumAttempt(j.prompt, j.createdAt)).filter((a): a is OverlayAttempt => a !== null);
  if (process.env.VIP_QUOTA_EXPERIMENT === "on") {
    // Extra-fixture identity survives a reschedule beyond the normal lookback.
    const reservations = await prisma.paidQuotaAttempt.findMany();
    for (const r of reservations) if (!attempts.some(a => a.fixtureApiId === r.fixtureApiId)) {
      const a = readVipPremiumAttempt(JSON.stringify({ intent: VIP_PREMIUM_INTENT, fixtureApiId: r.fixtureApiId, kickoff: `${r.kickoffDay}T12:00:00+01:00` }), r.createdAt);
      if (a) attempts.push(a);
    }
  }
  return attempts;
}

/**
 * fixturesAwaitingDedicated, loaded: this pass's attempts and its drafts still
 * in review. Called by ordinary curation (geniusCuration.ts) through a dynamic
 * import, because this module imports that one.
 */
export async function loadFixturesAwaitingDedicated(
  rows: Parameters<typeof fixturesAwaitingDedicated>[0]["rows"],
  now: Date = new Date(),
): Promise<Set<string>> {
  if (rows.length === 0) return new Set();
  const [attempts, drafts] = await Promise.all([
    loadVipPremiumAttempts(now),
    prisma.prediction.findMany({
      where: {
        status: "PENDING_REVIEW",
        kickoff: { gt: now },
        OR: [
          { provenance: { in: [VIP_GENERATED_PROVENANCE, PREMIUM_GENERATED_PROVENANCE] } },
          { aiJob: { prompt: { contains: `"intent":"${VIP_PREMIUM_INTENT}"` } } },
        ],
      },
      select: { id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true },
    }),
  ]);
  return fixturesAwaitingDedicated({
    rows,
    attemptedFixtureApiIds: new Set(attempts.map((a) => a.fixtureApiId).filter((id): id is number => id != null)),
    openDraftKeys: new Set(drafts.map(paidFixtureKey)),
    now,
  });
}

type PaidCandidateRow = { id: string; leagueApiId: number | null; confidence: number; provenance: string | null; marketType: string; selection?: unknown; model?: string | null; kickoff: Date | null; fixtureApiId: number | null; homeTeamApiId: number | null; awayTeamApiId: number | null };

/**
 * Assess every ordinary row on the day that meets the tier's confidence floor:
 * the #175 rule (assessPaidCuration) and the value assessment (calibrated
 * probability and expected value at the median price usable NOW). Reads
 * FixtureOddsCache only; writes nothing.
 *
 * A quote is read only if it was taken before kickoff and is no older than
 * PAID_CURATION_QUOTE_MAX_AGE_MS; otherwise the row is judged unpriced (a
 * VIP-route row stays eligible under #175, a widened row does not, and no row
 * can show value).
 */
export async function assessPaidCandidates(
  rows: ReadonlyArray<PaidCandidateRow>,
  tier: PaidTier,
  now: Date = new Date(),
  artifact: CalibrationArtifact | null = calibrationArtifact(),
  minEvLower = paidValueMinEvLower(),
): Promise<PaidCandidateAssessment[]> {
  const floor = tier === "PREMIUM" ? PREMIUM_CONFIDENCE_FLOOR : VIP_CONFIDENCE_FLOOR;
  const candidates = rows.filter((r) => calibratedPaidConfidence(r.confidence, r.model) >= floor && !isDedicated(r.provenance) && !isPaidOnlyProvenance(r.provenance) && r.marketType !== "SAME_GAME_DOUBLE");
  if (candidates.length === 0) return [];
  const widened = paidCurationWidened(rows);
  const keyOf = (r: (typeof candidates)[number]) => matchKey(r);
  const keys = [...new Set(candidates.map(keyOf).filter((k): k is string => !!k))];
  const cached = keys.length
    ? await prisma.fixtureOddsCache.findMany({ where: { matchKey: { in: keys } }, select: { matchKey: true, oddsJson: true, fetchedAt: true } })
    : [];
  const byKey = new Map(cached.map((c) => [c.matchKey, c]));
  return candidates.map((r) => {
    const q = byKey.get(keyOf(r) ?? "");
    const usable = !!q && usableCurationQuote(q.fetchedAt, r.kickoff, now);
    const odds = usable ? (q!.oddsJson as unknown as FixtureOdds | null) : null;
    const price = odds ? pickPrice(odds, r.marketType, r.selection) : null;
    const verdict = assessPaidCuration({
      // Calibrated: the gap is judged on the reference scale, like the floor.
      confidence: calibratedPaidConfidence(r.confidence, r.model),
      vipRoute: r.provenance === VIP_ROUTE_PROVENANCE,
      widenedScope: widened && PAID_WIDENED_LEAGUE_IDS.includes(r.leagueApiId ?? -1),
      price,
      marketFloor: tier === "PREMIUM" ? PREMIUM_MARKET_FLOOR : VIP_MARKET_FLOOR,
      maxMarketProbability: PAID_MAX_MARKET_PROBABILITY,
    });
    const provider = providerOf(r.model);
    const executable = price && !price.derived ? price : null;
    const cal = artifact && executable?.fair != null
      ? applyCalibration(artifact, { provider, marketType: r.marketType, rawConfidence: r.confidence, marketProbability: executable.fair })
      : null;
    const pDraw = odds ? (devigProbability(odds, "Match Winner", "Draw")?.probability ?? null) : null;
    const value = assessValue({
      marketType: r.marketType,
      rawConfidence: r.confidence,
      price,
      pDraw: pDraw != null ? pDraw / 100 : null,
      estimate: cal?.withMarket != null ? { p: cal.withMarket, se: cal.withMarketSE ?? 0, version: cal.version } : null,
      minEvLower,
    });
    return {
      id: r.id,
      fixtureKey: paidFixtureKey(r),
      provider,
      marketType: r.marketType,
      leagueApiId: r.leagueApiId,
      rawConfidence: r.confidence,
      rule: { eligible: verdict.eligible, tag: verdict.eligible ? verdict.basis : verdict.reason },
      value,
      quoteAgeMinutes: usable && q?.fetchedAt ? Math.round((now.getTime() - q.fetchedAt.getTime()) / 60_000) : null,
      reliabilityPrice: captureReliabilityPrice(q, r.marketType, r.selection),
    };
  });
}

/** Paid curation's #175 market check alone, as a verdict per row id. Kept for callers that only need admission. */
export async function loadPaidCurationVerdicts(rows: ReadonlyArray<PaidCandidateRow>, tier: PaidTier, now: Date = new Date()): Promise<Map<string, boolean>> {
  return combinePaidDecisions(await assessPaidCandidates(rows, tier, now, null), "current").verdicts;
}

/**
 * Everything paid curation needs from this module for one run: verdicts and,
 * in value mode, ordering — per PAID_SELECTION_MODE (src/lib/paidSelectionMode.ts)
 * — and the assessments for the shadow log.
 */
export async function loadPaidCurationDecision(rows: ReadonlyArray<PaidCandidateRow>, tier: PaidTier, now: Date = new Date(), artifact: CalibrationArtifact | null = calibrationArtifact()) {
  const effective = effectivePaidSelection();
  if (effective.mode === "current") {
    const baselineAssessments = await assessPaidCandidates(rows, tier, now, null);
    return {
      effective, assessments: [] as PaidCandidateAssessment[],
      researchAssessments: reliabilityControls().diagnostics ? baselineAssessments : undefined,
      ...combinePaidDecisions(baselineAssessments, "current"),
    };
  }
  try {
    const assessments = await assessPaidCandidates(rows, tier, now, artifact);
    const decision = combinePaidDecisions(assessments, effective.live);
    return { effective: { ...effective, fallback: effective.fallback ?? decision.fallback }, assessments, researchAssessments: reliabilityControls().diagnostics ? assessments : undefined, ...decision };
  } catch (error) {
    // Assessment must never be able to break live curation: fall back to the
    // #175 rule exactly as current mode computes it, and say so in the log.
    console.error("[paid-selection] value assessment failed; using the #175 rule", error);
    const baselineAssessments = await assessPaidCandidates(rows, tier, now, null);
    return {
      effective: { ...effective, live: "current" as const, fallback: "ASSESSMENT_FAILED" },
      assessments: [] as PaidCandidateAssessment[],
      researchAssessments: reliabilityControls().diagnostics ? baselineAssessments : undefined,
      ...combinePaidDecisions(baselineAssessments, "current"),
    };
  }
}

/** Current-mode reliability is independent of the legacy paid-selection shadow log. */
export function shouldRecordPaidSelection(mode: ReturnType<typeof effectivePaidSelection>["mode"]): boolean {
  return mode !== "current" || reliabilityControls().diagnostics;
}

/** Shadow log job name. One row per paid curation run, mode shadow or value. */
export const JOB_PAID_SELECTION_SHADOW = "paid-selection-shadow" as const;

/**
 * Record one curation run's assessments as a JobRun: the point-in-time
 * evidence (price, books, quote age, calibrated probability, EV and every
 * rejection reason, plus what the live rule did) that future activation must be
 * judged on. Best effort: a failed write never affects curation.
 */
export async function recordPaidSelectionShadow(input: {
  category: string;
  day: string;
  effective: ReturnType<typeof effectivePaidSelection>;
  assessments: readonly PaidCandidateAssessment[];
  /** Research-only assessment channel; never used by planCuration. */
  researchAssessments?: readonly PaidCandidateAssessment[];
  selectedIds: readonly string[];
  plan: Record<string, unknown>;
  /** Sprint 05: the curation rows, so the shadow quality layer can read kickoff and selection. Optional. */
  rows?: ReadonlyArray<{ id: string; kickoff: Date | null; selection?: unknown }>;
  now?: Date;
}): Promise<void> {
  if (input.rows) {
    try { await recordReliability({tier:input.category, assessments:input.researchAssessments ?? input.assessments, rows:input.rows,
      selectedIds:input.selectedIds, now:input.now ?? new Date()}); }
    catch(error) { console.error("[reliability] observer failed",error); }
  }
  // Preserve current mode's lack of legacy shadow logging; only the independent observer runs.
  if (input.effective.mode === "current") return;
  const selected = new Set(input.selectedIds);
  // Shadow-only candidate-quality decisions (paidCandidateQuality.ts). Never
  // read by curation; a failure here only loses the extra record.
  let quality: unknown = null;
  if (input.rows && paidQualityPolicyMode() === "shadow") {
    try {
      const now = input.now ?? new Date();
      quality = shadowQualityRecord(
        [...input.assessments], new Map(input.rows.map((r) => [r.id, r])),
        input.category === "PREMIUM" ? "PREMIUM" : "VIP", now, input.selectedIds,
      );
    } catch (error) {
      console.error("[paid-selection] shadow quality record failed", error);
      quality = { error: "QUALITY_RECORD_FAILED" };
    }
  }
  const s = summarisePaidAssessments(input.assessments);
  const integrity = auditPaidSelectionConcentration(input.assessments, input.selectedIds);
  const artifact = calibrationArtifact();
  try {
    await prisma.jobRun.create({
      data: {
        job: JOB_PAID_SELECTION_SHADOW,
        ok: true,
        summary: `${input.category} ${input.day} mode ${input.effective.mode}/${input.effective.live}${input.effective.fallback ? ` (fallback ${input.effective.fallback})` : ""}: ${s.candidates} at floor, ${s.priced} priced, ${s.ruleEligible} pass #175, ${s.valueEligible} show value, ${s.both} both; feed ${input.selectedIds.length}`,
        detail: JSON.parse(JSON.stringify({
          ...input.effective,
          category: input.category,
          day: input.day,
          calibrationVersion: artifact?.version ?? null,
          calibrationActive: !!artifact?.active,
          summary: s,
          integrity,
          quality,
          plan: input.plan,
          candidates: input.assessments.map((a) => ({ ...a, selected: selected.has(a.id) })),
        })),
      },
    });
  } catch (error) {
    console.error("[paid-selection] could not record the shadow log", error);
  }
}

export type TargetSelection = {
  /** Cache-only observability, present even while experimental attempts are off. */
  readiness?: {
    fixtureDays: ReturnType<typeof paidFixtureReadiness>;
    oddsBeforeWarming: ReturnType<typeof summarisePaidOdds>;
    oddsAfterWarming: ReturnType<typeof summarisePaidOdds>;
  };
  /** Cache-qualified rich-day allowance; absent when the experiment switch is off. */
  experiment?: { enabled: boolean; quotas: Record<string, number>; eligibleFixtures: { day: string; fixtureApiId: number }[] };
  targets: VipPremiumTarget[];
  /** Covered (ledger SUCCEEDED) fixtures inside the paid-generation window. */
  considered: number;
  /** ...of which pass every pre-odds rule: paid scope, live context, no dedicated pick, not yet attempted. */
  inScope: number;
  /** ...of which carry a quote fresh enough for the gate to read. */
  freshlyPriced: number;
  /** ...of which the market already prices at or above the VIP bar, at enough books. */
  qualified: number;
  /** api-football odds calls this run made (one per fixture priced on demand). */
  oddsCalls: number;
  /** ...of which returned a quote. */
  warmed: number;
  /** Why each considered fixture was not targeted. */
  skipped: Partial<Record<OverlaySkipReason | OddsSkipReason, number>>;
  /** Diagnostic: warm-band candidates skipped on this run and why (vipPremiumOverlay.ts WarmBandSkip). Never read by a decision. */
  warmBandSkips?: WarmBandSkip[];
  /** The core was thin, so this run also looked at the widened competitions. */
  widened: boolean;
  /** Covered core fixtures inside the window. */
  coreFixtures: number;
  /**
   * Spare kickoff-day quota (PAID_SPARE_QUOTA_WIDENING; vipPremiumOverlay.ts).
   * Absent when off. Under shadow nothing here affects the run.
   */
  spareQuota?: {
    mode: SpareQuotaMode;
    /** Spare slots per Lagos kickoff day, after reserving one per attemptable core fixture. */
    slots: Record<string, number>;
    /** Widened-scope fixtures on those days that pass every other pre-odds rule. */
    eligible: number;
    /** ...of which the quote already cached (no call made for them under shadow) is fresh and at the VIP bar. */
    qualifiedFromCache: number;
    /** Up to five of them, for the record. */
    wouldTarget: Array<{ fixture: string; kickoff: string; leagueApiId: number; marketProbability: number }>;
  };
};

/**
 * Which covered fixtures deserve a paid-tier attempt now — market first.
 *
 * Reads the ledger (SUCCEEDED rows only), the rows on each fixture, this pass's
 * previous attempts and backoffs, then prices on demand only what the gate
 * could not already read (vipPremiumOddsToWarm), then keeps fixtures the market
 * puts at or above the VIP bar. Writes nothing but FixtureOddsCache, through
 * refreshOddsCache — the odds workload's own writer, with its own back-off.
 */
export async function selectVipPremiumTargets(
  now: Date = new Date(),
  limit = paidDailyAttempts(),
  options: {
    warmOdds?: boolean;
    /** VERIFICATION ONLY (scripts/verify-vip-premium-pass.ts): drops the paid-scope restriction. */
    anyLeague?: boolean;
  } = {},
): Promise<TargetSelection> {
  const from = new Date(now.getTime() + paidMinLeadHours() * 3_600_000);
  const until = new Date(now.getTime() + paidLookaheadHours() * 3_600_000);
  const [ledger, rows, attempts, backoffs] = await Promise.all([
    prisma.generationAttempt.findMany({
      where: { kickoff: { gte: from, lte: until }, status: "SUCCEEDED", fixtureApiId: { not: null } },
      select: { matchKey: true, fixtureApiId: true, leagueApiId: true, leagueName: true, homeTeam: true, awayTeam: true, kickoff: true, round: true, status: true },
    }),
    prisma.prediction.findMany({
      where: { kickoff: { gte: from, lte: until }, status: { not: "ARCHIVED" } },
      select: { id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, status: true, provenance: true, contextComplete: true, aiJobId: true },
    }),
    loadVipPremiumAttempts(now),
    prisma.appLock.findMany({ where: { key: { startsWith: VIP_PREMIUM_BACKOFF_LOCK_PREFIX }, expiresAt: { gt: now } }, select: { key: true } }),
  ]);
  const backingOff = new Set(backoffs.map((b) => Number(b.key.slice(VIP_PREMIUM_BACKOFF_LOCK_PREFIX.length))).filter(Number.isFinite));
  // Which rows without match context came from the early lane (cache-only
  // evidence). One read, limited to those rows; the rest stay unmarked.
  const earlyJobs = await earlyLaneJobIds(rows.map((r) => r.aiJobId));
  const overlayRows = rows.map((r) => ({ ...r, earlyLane: !!r.aiJobId && earlyJobs.has(r.aiJobId) }));
  const used = attemptsByKickoffDay(attempts);

  // Spare kickoff-day quota: one database read, no provider call.
  const spareMode = options.anyLeague ? "off" : spareQuotaWideningMode();
  let spareSlots = new Map<string, number>();
  if (spareMode !== "off") {
    const coreLedger = await prisma.generationAttempt.findMany({
      // Through the end of the last Lagos day the window touches, so a day's
      // later core fixtures are reserved before any of them enters the window.
      where: { kickoff: { gte: from, lte: new Date(until.getTime() + 24 * 3_600_000) }, leagueApiId: { in: [...PAID_CORE_LEAGUE_IDS] } },
      select: { fixtureApiId: true, leagueApiId: true, kickoff: true, status: true },
    });
    spareSlots = spareQuotaSlotsByDay({
      days: ledger.map((l) => lagosDateKey(l.kickoff)),
      coreLedger,
      attempted: new Set(attempts.map((a) => a.fixtureApiId).filter((id): id is number => id != null)),
      used,
      quota: paidDailyAttempts(),
      now,
    });
  }

  const plan = planVipPremiumCandidates({
    ledger: ledger.filter((l) => l.kickoff).map((l) => ({ ...l, kickoff: l.kickoff! })),
    rows: overlayRows,
    attempts,
    backingOff,
    now,
    anyLeague: options.anyLeague,
    ...(spareMode !== "off" ? { spareQuota: { mode: spareMode, slots: spareSlots } } : {}),
  });

  const readQuotes = async (keys: string[]) =>
    keys.length
      ? await prisma.fixtureOddsCache.findMany({
          where: { matchKey: { in: keys } },
          select: { matchKey: true, oddsJson: true, fetchedAt: true, lastAttemptAt: true, lastError: true },
        })
      : [];
  const quotes = new Map<string, OverlayQuote & { lastError: string | null }>(
    (await readQuotes(plan.candidates.map((c) => c.matchKey))).map((q) => [
      q.matchKey,
      { oddsJson: (q.oddsJson as unknown as FixtureOdds | null) ?? null, fetchedAt: q.fetchedAt, lastAttemptAt: q.lastAttemptAt, lastError: q.lastError },
    ]),
  );

  const oddsBeforeWarming = summarisePaidOdds(plan.candidates.map(c => vipPremiumOddsDiagnostic(c, quotes.get(c.matchKey), now)));
  let oddsCalls = 0;
  let warmed = 0;
  if (options.warmOdds) {
    const due = vipPremiumOddsToWarm(plan.candidates, quotes, now);
    if (due.length) {
      const { refreshOddsCache } = await import("@/lib/enrichment");
      for (const c of due) {
        oddsCalls++;
        try {
          const r = await refreshOddsCache({ matchKey: c.matchKey, fixtureApiId: c.fixtureApiId, kickoff: c.kickoff, kind: "candidate" });
          if (r.result === "ok") warmed++;
        } catch {
          // A fixture the provider will not price is not a failure of the pass;
          // refreshOddsCache records its own lastError, and the target simply
          // does not qualify below.
        }
      }
      for (const q of await readQuotes(due.map((c) => c.matchKey))) {
        quotes.set(q.matchKey, { oddsJson: (q.oddsJson as unknown as FixtureOdds | null) ?? null, fetchedAt: q.fetchedAt, lastAttemptAt: q.lastAttemptAt, lastError: q.lastError });
      }
    }
  }

  const experiment = options.anyLeague ? null : quotaExperimentConfig(process.env, now);
  // Cache-only eligibility: no extra warming budget and no threshold changes.
  const eligible = qualifyVipPremiumTargets(plan.candidates, quotes, now, plan.candidates.length, undefined, spareSlots).targets;
  const eligibleFixtures = eligible.map(c => ({ day: lagosDateKey(c.kickoff), fixtureApiId: c.fixtureApiId }));
  const quotas = experimentalDays(attempts.map(a => ({ day: attemptKickoffDay(a), fixtureApiId: a.fixtureApiId })), eligibleFixtures, experiment?.extra ?? 0);
  const odds = qualifyVipPremiumTargets(plan.candidates, quotes, now, limit, { used, quota: paidDailyAttempts(), byDay: quotas }, spareSlots);

  let spareQuota: TargetSelection["spareQuota"];
  if (plan.spareQuota) {
    const eligible = plan.spareQuota.eligible;
    // Shadow reads the cache only; "on" candidates were already priced above.
    const shadowQuotes = new Map(quotes);
    for (const q of await readQuotes(eligible.filter((c) => !shadowQuotes.has(c.matchKey)).map((c) => c.matchKey))) {
      shadowQuotes.set(q.matchKey, { oddsJson: (q.oddsJson as unknown as FixtureOdds | null) ?? null, fetchedAt: q.fetchedAt, lastAttemptAt: q.lastAttemptAt, lastError: q.lastError });
    }
    const would = qualifyVipPremiumTargets(eligible, shadowQuotes, now, eligible.length, { used, quota: paidDailyAttempts() }, spareSlots);
    spareQuota = {
      mode: plan.spareQuota.mode,
      slots: Object.fromEntries(spareSlots),
      eligible: eligible.length,
      qualifiedFromCache: would.qualified,
      wouldTarget: would.targets.slice(0, 5).map((t) => ({ fixture: `${t.homeTeam} vs ${t.awayTeam}`, kickoff: t.kickoff.toISOString(), leagueApiId: t.leagueApiId, marketProbability: Number(t.marketProbability.toFixed(1)) })),
    };
  }
  return {
    readiness: {
      fixtureDays: paidFixtureReadiness(attempts.map(a => ({ day: attemptKickoffDay(a), fixtureApiId: a.fixtureApiId })), eligibleFixtures),
      oddsBeforeWarming,
      oddsAfterWarming: summarisePaidOdds(plan.candidates.map(c => vipPremiumOddsDiagnostic(c, quotes.get(c.matchKey), now))),
    },
    ...(process.env.VIP_QUOTA_EXPERIMENT === "on" ? { experiment: { enabled: !!experiment, quotas: Object.fromEntries(quotas), eligibleFixtures } } : {}),
    targets: odds.targets,
    considered: plan.considered,
    inScope: plan.candidates.length,
    freshlyPriced: odds.freshlyPriced,
    qualified: odds.qualified,
    oddsCalls,
    warmed,
    skipped: { ...plan.skipped, ...odds.skipped },
    warmBandSkips: odds.warmBandSkips,
    widened: plan.widened,
    coreFixtures: plan.coreFixtures,
    ...(spareQuota ? { spareQuota } : {}),
  };
}

/**
 * Leave a fixture alone for VIP_PREMIUM_RETRY_BACKOFF_MS after its generation
 * threw before an AIJob was written. A draft that was generated needs no
 * backoff: its AIJob already marks the fixture attempted.
 */
export async function backOffVipPremiumFixture(fixtureApiId: number, now: Date = new Date()): Promise<void> {
  const key = `${VIP_PREMIUM_BACKOFF_LOCK_PREFIX}${fixtureApiId}`;
  const expiresAt = new Date(now.getTime() + VIP_PREMIUM_RETRY_BACKOFF_MS);
  await prisma.appLock
    .upsert({ where: { key }, create: { key, holder: "vip-premium", acquiredAt: now, expiresAt }, update: { acquiredAt: now, expiresAt } })
    .catch((error) => console.error("[vip-premium] could not record retry backoff", error));
}

// ── The gate ─────────────────────────────────────────────────────────────────

export type GateOutcome = {
  predictionId: string;
  fixture: string;
  market: string;
  pick: string;
  tier?: PaidTier;
  metal?: PaidMetal;
  verdict: MarketConfirmedVerdict;
};

export type GateRunResult = {
  evaluated: number;
  fixtures: number;
  promotedVip: GateOutcome[];
  promotedPremium: GateOutcome[];
  rejected: GateOutcome[];
  /** Passing selections dropped only because another on the same fixture ranked higher. */
  runnersUp: GateOutcome[];
  /** Passing selections not promoted because the fixture already has a live dedicated paid pick. */
  duplicateFixture: GateOutcome[];
  /** Drafts refused because the fixture already carries the same selection as a non-paid pick. */
  repeatsExisting: GateOutcome[];
  /** This pass's own drafts archived: a final rejection, a runner-up, or a fixture already decided. */
  archived: number;
  /**
   * Fixtures where no draft cleared the gate: the strongest draft is kept in
   * review for an admin (publish, move to another category, or rewrite)
   * instead of being archived (owner decision, 30 Nov 2026). The bar is not
   * lowered: nothing here is promoted or published automatically.
   */
  heldForAdmin: GateOutcome[];
  /** Drafts left in review because the quote was missing or stale when the gate read it. */
  heldForRequote: number;
  /** Dedicated picks published automatically (this run's promotions and earlier ones retried). */
  published: string[];
  /** Dedicated picks left in review because a publish-time check failed, with why. */
  publishHeld: Array<{ predictionId: string; blocks: PaidPublishBlock[] }>;
  /** Ordinary rows whose VIP/PREMIUM tag was removed because a dedicated pick was published on their fixture. */
  ordinaryPaidTagsRemoved: number;
  /** Near-misses queued for admin review on below-target days (never auto-published). */
  nearMiss: NearMissQueueResult;
  /** Benchmark survivors retained for admin review instead of archived (metals). */
  retainedSurvivors: GateOutcome[];
};

/** The provenance and value fields frozen onto a dedicated pick at promotion. Never throws. */
function entryValueRecord(row: { marketType: string; selection: unknown; confidence: number; aiJob?: { model?: string | null } | null }, odds: FixtureOdds | null) {
  try {
    const provider = providerOf(row.aiJob?.model ?? null);
    const artifact = calibrationArtifact();
    const price = odds ? pickPrice(odds, row.marketType, row.selection) : null;
    const executable = price && !price.derived ? price : null;
    const mapped = toBookmakerSelection(row.marketType, row.selection);
    const sourceSelection = odds && mapped ? findSelection(odds, mapped.market, mapped.value) : null;
    const namedQuotes = executable && sourceSelection?.quotes?.length
      ? sourceSelection.quotes.filter(q => q.bookmaker && Number.isFinite(q.odd) && q.odd > 1).slice(0, 5)
      : [];
    const cal = artifact && executable?.fair != null ? applyCalibration(artifact, { provider, marketType: row.marketType, rawConfidence: row.confidence, marketProbability: executable.fair }) : null;
    const pDraw = odds ? (devigProbability(odds, "Match Winner", "Draw")?.probability ?? null) : null;
    const value = assessValue({
      marketType: row.marketType, rawConfidence: row.confidence, price, pDraw: pDraw != null ? pDraw / 100 : null,
      estimate: cal?.withMarket != null ? { p: cal.withMarket, se: cal.withMarketSE ?? 0, version: cal.version } : null,
      minEvLower: paidValueMinEvLower(),
    });
    return { provider, model: row.aiJob?.model ?? null, calibrationVersion: artifact?.version ?? null, calibrationActive: !!artifact?.active, entryPrice: executable?.median ?? null, entryBookmakers: executable?.bookmakers ?? null, entryPriceBasis: executable ? "BOOKMAKER_MEDIAN_INDICATIVE" : "UNAVAILABLE", entryQuoteSelection: mapped ? { market: mapped.market, value: mapped.value } : null, entryQuoteSources: namedQuotes, entryBestBookmaker: executable ? sourceSelection?.bestBookmaker ?? null : null, entryBestPrice: executable ? sourceSelection?.best ?? null : null, valueAssessment: value };
  } catch {
    return {};
  }
}

/** PREMIUM is a strict subset: it also carries VIP, so the higher tier is never a narrower feed. */
export function categoriesForTier(tier: PaidTier): string[] {
  return tier === "PREMIUM" ? ["VIP", "PREMIUM"] : ["VIP"];
}

export function provenanceForTier(tier: PaidTier): string {
  return tier === "PREMIUM" ? PREMIUM_GENERATED_PROVENANCE : VIP_GENERATED_PROVENANCE;
}

/** Which of these AIJobs were early-lane jobs (intent EARLY_FREE). One read of the jobs only. */
export async function earlyLaneJobIds(ids: ReadonlyArray<string | null | undefined>): Promise<Set<string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return new Set();
  const rows = await prisma.aIJob.findMany({ where: { id: { in: unique }, prompt: { contains: `"intent":"${EARLY_FREE_GENERATION_INTENT}"` } }, select: { id: true } });
  return new Set(rows.map((r) => r.id));
}

type FixtureRef = { id: string; fixtureApiId: number | null; homeTeamApiId: number | null; awayTeamApiId: number | null; kickoff: Date | null };

/** Every non-archived row on the same fixture as `ref`, with its paid tags. */
/** Live (not archived) rows on a fixture. Read-only; also used by scripts/run-alt-market-experiment.ts. */
export async function liveRowsOnFixture(ref: FixtureRef) {
  const byTeams = ref.homeTeamApiId != null && ref.awayTeamApiId != null && !!ref.kickoff;
  if (!byTeams && ref.fixtureApiId == null) return [];
  const key = paidFixtureKey(ref);
  const dayMs = 36 * 3_600_000;
  const candidates = await prisma.prediction.findMany({
    where: {
      status: { not: "ARCHIVED" },
      OR: [
        ...(ref.fixtureApiId != null ? [{ fixtureApiId: ref.fixtureApiId }] : []),
        ...(ref.homeTeamApiId != null && ref.awayTeamApiId != null && ref.kickoff
          ? [{ homeTeamApiId: ref.homeTeamApiId, awayTeamApiId: ref.awayTeamApiId, kickoff: { gte: new Date(ref.kickoff.getTime() - dayMs), lte: new Date(ref.kickoff.getTime() + dayMs) } }]
          : []),
      ],
    },
    select: {
      id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, provenance: true, status: true,
      marketType: true, selection: true, market: true, pick: true, aiJobId: true,
      categories: { select: { category: true } },
    },
  });
  const onFixture = candidates.filter((r) => paidFixtureKey(r) === key || (ref.fixtureApiId != null && r.fixtureApiId === ref.fixtureApiId));
  const early = await earlyLaneJobIds(onFixture.map((r) => r.aiJobId));
  return onFixture.map((r) => ({ ...r, earlyLane: !!r.aiJobId && early.has(r.aiJobId) }));
}

/**
 * The selections already live on a target's fixture, as "Market: Pick" labels
 * for the prompt (lowerRiskPickBlock). Every non-archived row counts, hidden
 * combo legs included: a paid pick that repeats a leg would still be a pick the
 * reader can already see inside a free double.
 */
export async function existingPicksOnFixture(target: {
  fixtureApiId: number;
  homeTeamApiId: number;
  awayTeamApiId: number;
  kickoff: Date;
}): Promise<string[]> {
  // An unpublished early-lane draft does not steer the paid pick (paidRepeatRows).
  const rows = paidRepeatRows(await liveRowsOnFixture({ id: "", ...target }));
  return [...new Set(rows.filter((r) => r.marketType !== "SAME_GAME_DOUBLE").map((r) => `${r.market}: ${r.pick}`))];
}

const isDedicated = (provenance: string | null) => (DEDICATED_PAID_PROVENANCES as readonly string[]).includes(provenance ?? "");

/**
 * Publish a dedicated paid pick with no reviewer, if and only if it clears
 * paidAutoPublishVerdict — re-checked here against the row as persisted, the
 * fixture as it stands and the quote in the cache NOW. Otherwise it stays
 * PENDING_REVIEW, untouched; it claims no fixture while it waits (curation
 * reads only PUBLISHED dedicated picks), so a valid ordinary paid pick is
 * never suppressed by a draft nobody can see.
 *
 * Publication goes through applyReviewAction: the same transition, audit
 * fields and NEW_PREDICTION event a human publish writes, attributed to
 * `actorId`. Only once it has published does the pick take its fixture: any
 * VIP/PREMIUM tag on an ordinary row there is removed (from PAID_TIER_CUTOVER's
 * day on; earlier days are left alone). Every other category on those rows is
 * kept.
 */
export async function autoPublishVipPremiumPrediction(
  predictionId: string,
  actorId: string,
  now: Date = new Date(),
): Promise<{ published: boolean; blocks: PaidPublishBlock[]; ordinaryPaidTagsRemoved: number }> {
  const row = await prisma.prediction.findUnique({
    where: { id: predictionId },
    include: { categories: true, aiJob: { select: { prompt: true, createdAt: true, model: true } } },
  });
  if (!row) return { published: false, blocks: ["NOT_DEDICATED_PAID"], ordinaryPaidTagsRemoved: 0 };

  const key = paidFixtureKey(row);
  const [onFixture, ledger, quote, sameDayAttempts] = await Promise.all([
    liveRowsOnFixture(row),
    row.fixtureApiId != null
      ? prisma.generationAttempt.findFirst({ where: { fixtureApiId: row.fixtureApiId }, orderBy: { lastAttemptAt: "desc" }, select: { status: true } })
      : Promise.resolve(null),
    prisma.fixtureOddsCache.findFirst({ where: { matchKey: key }, select: { oddsJson: true, fetchedAt: true } }),
    row.aiJob ? loadVipPremiumAttempts(row.aiJob.createdAt) : Promise.resolve([]),
  ]);
  // This attempt's position among attempts for the same kickoff day, made no
  // later than it (attemptKickoffDay). Within VIP_PREMIUM_DAILY_QUOTA or held.
  const own = row.aiJob ? readVipPremiumAttempt(row.aiJob.prompt, row.aiJob.createdAt) : null;
  const attemptNumber = own
    ? sameDayAttempts.filter((a) => attemptKickoffDay(a) === attemptKickoffDay(own) && a.createdAt <= own.createdAt).length
    : Infinity;
  let experimentalJob = false;
  try { experimentalJob = JSON.parse(row.aiJob?.prompt ?? "{}").quotaExperiment === "vip-quota-v1"; } catch { /* invalid attribution fails closed */ }
  const experiment = quotaExperimentConfig(process.env, now);
  let withinQuota = attemptNumber <= paidDailyAttempts() && !experimentalJob;
  if (!withinQuota && experimentalJob && row.fixtureApiId != null && experiment) {
    const reservation = await prisma.paidQuotaAttempt.findUnique({ where: { fixtureApiId: row.fixtureApiId } });
    const extra = experiment.extra;
    withinQuota = !!reservation && row.aiJob != null && reservation.experiment === "vip-quota-v1"
      && reservation.createdAt <= row.aiJob.createdAt && reservation.usageReliable && reservation.modelRequests === 1
      && reservation.kickoffDay === lagosDateKey(row.kickoff ?? new Date(0))
      && attemptNumber <= paidDailyAttempts() + extra;
  }
  const others = onFixture.filter((r) => r.id !== row.id);

  const verdict = evaluateMarketConfirmed({
    marketType: row.marketType,
    selection: row.selection as Selection,
    confidence: row.confidence,
    model: row.aiJob?.model ?? null,
    odds: (quote?.oddsJson as unknown as FixtureOdds | null) ?? null,
    fetchedAt: quote?.fetchedAt ?? null,
    now,
  });
  if (row.kickoff && row.kickoff.getTime() - now.getTime() < PAID_MIN_PUBLISH_LEAD_MS) {
    return { published: false, blocks: ["TOO_CLOSE_TO_KICKOFF"], ordinaryPaidTagsRemoved: 0 };
  }
  const { publish, blocks } = paidAutoPublishVerdict(
    {
      provenance: row.provenance,
      intent: row.aiJob ? intentOf(row.aiJob.prompt) : null,
      status: row.status,
      rewriteCount: row.rewriteCount,
      marketType: row.marketType,
      confidence: row.confidence,
      model: row.aiJob?.model ?? null,
      contextComplete: row.contextComplete,
      leagueApiId: row.leagueApiId,
      categories: row.categories.map((c) => c.category),
    },
    verdict,
    paidPublishFixture(row, ledger?.status ?? null, onFixture, withinQuota),
  );
  if (!publish) return { published: false, blocks, ordinaryPaidTagsRemoved: 0 };

  // Publication, its immutable indicative quote and the notification event
  // must commit together; a failed transaction leaves the draft untouched.
  const publicationRecord = entryValueRecord(row, (quote?.oddsJson as unknown as FixtureOdds | null) ?? null);
  const publicationEvidence = {
    ...publicationRecord,
    quoteFetchedAt: quote?.fetchedAt?.toISOString() ?? null,
    confirmedAt: now.toISOString(),
    evidenceKind: "PUBLICATION_INDICATIVE",
  };
  try {
    const published = await publishPaidPredictionAtomically(row, actorId, publicationEvidence);
    if (!published) return { published: false, blocks: ["CONCURRENT_OR_STALE_PUBLISH"], ordinaryPaidTagsRemoved: 0 };
  } catch (error) {
    if (error instanceof KickoffPassedError) return { published: false, blocks: ["KICKED_OFF"], ordinaryPaidTagsRemoved: 0 };
    if (error instanceof PaidPublicationEvidenceError) return { published: false, blocks: ["INVALID_PUBLICATION_EVIDENCE"], ordinaryPaidTagsRemoved: 0 };
    if (isFreeSingleCapError(error)) return { published: false, blocks: ["MATCH_FULL"], ordinaryPaidTagsRemoved: 0 };
    throw error;
  }

  // The fixture's one paid pick is now this one.
  const ordinaryPaid = isLegacyPaidTierDay(row.kickoff)
    ? []
    : others.filter((r) => !isDedicated(r.provenance) && r.categories.some((c) => (PAID_TIER_CATEGORIES as readonly string[]).includes(c.category)));
  if (ordinaryPaid.length) {
    await prisma.predictionCategoryLink.deleteMany({
      // manual: false — an admin's hand-assigned paid tag is never taken out.
      where: { predictionId: { in: ordinaryPaid.map((r) => r.id) }, category: { in: [...PAID_TIER_CATEGORIES] }, manual: false },
    });
  }
  return { published: true, blocks: [], ordinaryPaidTagsRemoved: ordinaryPaid.length };
}

/**
 * Applies the odds-agreement gate to drafts this pass produced, and promotes at
 * most one per fixture to the tier it earns (paidTierFor).
 *
 * Runs AFTER generation rather than inside it, so the model is never told what
 * the market thinks — being shown the price would let it anchor to it, and the
 * agreement being measured would stop being independent.
 *
 * Only rows whose own AIJob carried this pass's intent are considered. An
 * ordinary prediction that happens to agree with the market is not a paid-tier
 * pick; it was not generated for that purpose and was never held to this bar.
 *
 * ONE PAID PICK PER FIXTURE. A fixture that already carries a live dedicated
 * paid row keeps it; this pass does not promote a second.
 *
 * PUBLICATION. With an `actorId`, a promoted pick is published at once if it
 * clears the full publish-time gate (autoPublishVipPremiumPrediction), and so
 * are earlier promotions still waiting in review whose quote has since become
 * readable. Only a PUBLISHED dedicated pick takes its fixture from ordinary
 * paid picks; one left in review claims nothing.
 *
 * NO DUPLICATES LEFT IN REVIEW. The fixture already has ordinary coverage, so
 * this pass's other drafts on it — final rejections, runners-up, or everything
 * once the fixture is decided — are archived rather than left for a reviewer to
 * publish beside the ordinary picks. Drafts rejected only for a missing or
 * stale quote stay in review and are re-judged next run.
 *
 * Without an `actorId` (or on a dry run) nothing is published, and a promoted
 * pick waits for a reviewer like any other row.
 */
export async function applyVipPremiumGate(options: { now?: Date; dryRun?: boolean; actorId?: string } = {}): Promise<GateRunResult> {
  const now = options.now ?? new Date();

  const drafts = await prisma.prediction.findMany({
    where: {
      status: "PENDING_REVIEW",
      provenance: { notIn: [VIP_GENERATED_PROVENANCE, PREMIUM_GENERATED_PROVENANCE, PAID_REVIEW_PROVENANCE] },
      kickoff: { gt: now },
      aiJobId: { not: null },
    },
    select: {
      id: true, marketType: true, selection: true, confidence: true, market: true, pick: true,
      homeTeam: true, awayTeam: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, fixtureApiId: true,
      aiJob: { select: { prompt: true, model: true } },
    },
  });

  const mine = drafts.filter((d) => d.aiJob && intentOf(d.aiJob.prompt) === VIP_PREMIUM_INTENT);

  // One odds read per fixture, not per draft: a multi-market job produces
  // several rows on one fixture and they all price against the same quote.
  const byFixture = new Map<string, typeof mine>();
  for (const d of mine) {
    const key = paidFixtureKey(d);
    if (!byFixture.has(key)) byFixture.set(key, []);
    byFixture.get(key)!.push(d);
  }
  const cached = byFixture.size
    ? await prisma.fixtureOddsCache.findMany({
        where: { matchKey: { in: [...byFixture.keys()] } },
        select: { matchKey: true, oddsJson: true, fetchedAt: true },
      })
    : [];
  const oddsByKey = new Map(cached.map((c) => [c.matchKey, c]));

  const result: GateRunResult = {
    evaluated: mine.length, fixtures: byFixture.size,
    promotedVip: [], promotedPremium: [], rejected: [], runnersUp: [], duplicateFixture: [], repeatsExisting: [],
    archived: 0, heldForRequote: 0, published: [], publishHeld: [], ordinaryPaidTagsRemoved: 0, heldForAdmin: [], nearMiss: { queued: [], daysBelowTarget: [], candidates: 0 }, retainedSurvivors: [],
  };

  const archive = async (ids: string[]) => {
    if (ids.length === 0) return;
    result.archived += ids.length;
    if (options.dryRun) return;
    // A plain status change on rows that were never published: no review
    // action, so no notification event — nobody has seen these drafts.
    await prisma.prediction.updateMany({ where: { id: { in: ids }, status: "PENDING_REVIEW" }, data: { status: "ARCHIVED" } });
  };

  for (const [key, group] of byFixture) {
    const entry = oddsByKey.get(key) ?? null;
    const odds = (entry?.oddsJson as unknown as FixtureOdds | null) ?? null;

    const scored = group.map((d) => ({
      id: d.id,
      row: d,
      verdict: evaluateMarketConfirmed({
        marketType: d.marketType,
        selection: d.selection as Selection,
        confidence: d.confidence,
        model: d.aiJob?.model ?? null,
        odds,
        fetchedAt: entry?.fetchedAt ?? null,
        now,
      }),
    }));

    const describe = (s: (typeof scored)[number], tier?: PaidTier): GateOutcome => ({
      predictionId: s.id,
      fixture: `${s.row.homeTeam} v ${s.row.awayTeam}`,
      market: s.row.market,
      pick: s.row.pick,
      tier,
      verdict: s.verdict,
    });

    // A paid pick is its own pick. A draft that repeats a selection the
    // fixture already carries (a free pick, a Banker, a leg of a free double)
    // is refused outright, whatever the market says: re-selling a pick a
    // reader can already see is not a paid pick.
    const onFixture = await liveRowsOnFixture(group[0]);
    const groupIds = new Set(group.map((d) => d.id));
    const others = paidRepeatRows(onFixture.filter((r) => !groupIds.has(r.id)));
    const repeats = new Set(scored.filter((s) => repeatsExistingPick(s.row, others)).map((s) => s.id));
    for (const s of scored) if (repeats.has(s.id)) result.repeatsExisting.push(describe(s));

    const tierOf = (s: (typeof scored)[number]) => (repeats.has(s.id) ? null : paidTierFor(s.verdict, s.row.confidence, s.row.aiJob?.model ?? null));
    for (const s of scored) if (!repeats.has(s.id) && !tierOf(s)) result.rejected.push(describe(s));

    // Metals (24 Dec 2026): every gate-passing selection is a benchmark
    // survivor and is NEVER thrown away. Up to maxPerFixture promote (never
    // two from one market family); the rest are retained for admin review.
    // PAID_METALS=off restores one-winner-and-archive.
    const metalsOn = paidMetalsEnabled();
    const passing = scored.filter((s) => tierOf(s)).sort(compareMarketConfirmed);
    const metalOfScored = (x: (typeof scored)[number]) => assessMetal({
      calibratedConfidence: x.verdict.calibratedConfidence,
      marketProbability: x.verdict.marketProbability,
      gapPP: x.verdict.gapPP,
      bookmakers: x.verdict.bookmakers,
      gateConfirmed: x.verdict.confirmed,
      adminApproved: true, // benchmark test only; Bronze still needs a human to publish
    });
    const retainForReview = async (items: typeof scored, why: string) => {
      for (const x of items) {
        const m = metalOfScored(x);
        result.retainedSurvivors.push({ ...describe(x, tierOf(x) ?? undefined), metal: m?.metal });
        if (options.dryRun) continue;
        await prisma.prediction.updateMany({
          where: { id: x.id, status: "PENDING_REVIEW" },
          data: {
            provenance: PAID_REVIEW_PROVENANCE,
            marketConfirmation: {
              nearMiss: !x.verdict.confirmed,
              retainedSurvivor: true,
              retainedWhy: why,
              tier: tierOf(x) ?? "VIP",
              metal: m?.metal ?? null,
              edgePP: m?.edgePP ?? null,
              fairOdds: m?.fairOdds ?? null,
              reasons: (m?.reasons ?? []).map((detail) => ({ code: "METAL", detail })),
              modelProbability: x.verdict.modelProbability,
              calibratedConfidence: x.verdict.calibratedConfidence,
              marketProbability: x.verdict.marketProbability,
              gapPP: x.verdict.gapPP,
              bookmakers: x.verdict.bookmakers,
              quoteFetchedAt: entry?.fetchedAt?.toISOString() ?? null,
              queuedAt: now.toISOString(),
            },
          },
        });
        const retainedCategories = m ? categoriesForMetal(m.metal) : ["VIP"];
        await setPredictionCategories(x.id, retainedCategories, undefined, undefined, { manual: true, manualCategories: retainedCategories });
      }
    };
    if (passing.length === 0) {
      const retryable = scored.filter(
        (s) => !repeats.has(s.id) && (RETRYABLE_GATE_REASONS as readonly string[]).includes(s.verdict.reason ?? ""),
      );
      result.heldForRequote += retryable.length;
      const rest = scored.filter((s) => !retryable.includes(s));
      const keep = retryable.length ? null : heldForAdminChoice(rest.filter((s) => !repeats.has(s.id)));
      if (keep) result.heldForAdmin.push(describe(keep));
      // Near-survivors (Bronze benchmark) are retained for a human, not archived.
      const nearSurvivors = metalsOn ? rest.filter((x) => x !== keep && !repeats.has(x.id) && metalOfScored(x)?.metal === "BRONZE") : [];
      if (nearSurvivors.length) await retainForReview(nearSurvivors, "bronze-benchmark");
      const retainedIds = new Set(nearSurvivors.map((x) => x.id));
      await archive(rest.filter((s) => s !== keep && !retainedIds.has(s.id)).map((s) => s.id));
      continue;
    }

    const existingDedicated = onFixture.filter(
      (r) => !groupIds.has(r.id) && (DEDICATED_PAID_PROVENANCES as readonly string[]).includes(r.provenance ?? ""),
    );
    if (existingDedicated.length && !metalsOn) {
      for (const s of passing) result.duplicateFixture.push(describe(s, tierOf(s)!));
      await archive(scored.map((s) => s.id));
      continue;
    }

    const scoredPassing = passing.map((x) => ({ ...x, marketType: x.row.marketType, score: metalOfScored(x)?.score ?? 0 }));
    const { promote, retain } = metalsOn
      ? selectFixtureSurvivors(scoredPassing, metalConfig())
      : { promote: scoredPassing.slice(0, 1), retain: [] as typeof scoredPassing };
    const promoteIds = new Set(promote.map((x) => x.id));
    for (const s of passing.filter((x) => !promoteIds.has(x.id))) result.runnersUp.push(describe(s));
    if (retain.length) await retainForReview(retain, existingDedicated.length ? "fixture-already-has-dedicated" : "per-fixture-family-cap");

    for (const winner of promote) {
      const tier = tierOf(winner)!;
      const m = metalOfScored(winner);
      (tier === "PREMIUM" ? result.promotedPremium : result.promotedVip).push({ ...describe(winner, tier), metal: m?.metal });
      if (!options.dryRun) {
        await prisma.prediction.update({
          where: { id: winner.id },
          data: {
            provenance: m?.metal === "PLATINUM" ? PREMIUM_GENERATED_PROVENANCE : provenanceForTier(tier),
            marketConfirmation: {
              modelProbability: winner.verdict.modelProbability,
              calibratedConfidence: winner.verdict.calibratedConfidence,
              marketProbability: winner.verdict.marketProbability,
              gapPP: winner.verdict.gapPP,
              bookmakers: winner.verdict.bookmakers,
              market: winner.verdict.market,
              value: winner.verdict.value,
              tier,
              metal: m?.metal ?? null,
              edgePP: m?.edgePP ?? null,
              fairOdds: m?.fairOdds ?? null,
              metalReasons: m?.reasons ?? [],
              quoteFetchedAt: entry?.fetchedAt?.toISOString() ?? null,
              confirmedAt: now.toISOString(),
              ...entryValueRecord(winner.row, odds),
            },
          },
        });
        await setPredictionCategories(winner.id, metalsOn && m ? categoriesForMetal(m.metal) : categoriesForTier(tier));
      }
    }
    // Archive only true rejects/repeats. Survivors promoted or retained above.
    const survivorIds = new Set([...promoteIds, ...retain.map((x) => x.id)]);
    const nearSurvivors = metalsOn ? scored.filter((x) => !survivorIds.has(x.id) && !repeats.has(x.id) && !tierOf(x) && metalOfScored(x)?.metal === "BRONZE") : [];
    if (nearSurvivors.length) await retainForReview(nearSurvivors, "bronze-benchmark");
    const keptIds = new Set([...survivorIds, ...nearSurvivors.map((x) => x.id)]);
    await archive(scored.filter((s) => !keptIds.has(s.id)).map((s) => s.id));
  }

  // Publish every promoted pick still in review that now clears the full gate:
  // this run's promotions, and earlier ones whose quote was stale at the time.
  if (options.actorId && !options.dryRun) {
    const pending = await prisma.prediction.findMany({
      where: { status: "PENDING_REVIEW", provenance: { in: [VIP_GENERATED_PROVENANCE, PREMIUM_GENERATED_PROVENANCE] }, kickoff: { gt: now } },
      select: { id: true },
    });
    for (const { id } of pending) {
      const r = await autoPublishVipPremiumPrediction(id, options.actorId, now);
      if (r.published) result.published.push(id);
      else result.publishHeld.push({ predictionId: id, blocks: r.blocks });
      result.ordinaryPaidTagsRemoved += r.ordinaryPaidTagsRemoved;
    }
  }

  // Thin-day safety net (owner decision, 21 Dec 2026): when a kickoff day is
  // below the paid supply target, queue the best near-miss markets for admin
  // review — separate from other picks, never auto-published. Runs after
  // promotion/publish so supply counts include this run. Failure here must
  // never fail the gate.
  if (!options.dryRun) {
    result.nearMiss = await collectPaidNearMisses(now).catch((err) => {
      console.error("[paid-review] near-miss queue failed", err);
      return { queued: [], daysBelowTarget: [], candidates: 0 };
    });
  }

  return result;
}

/**
 * The draft kept for admin review when none cleared the paid gate: highest
 * model confidence, then the smallest model-market gap (no market reading
 * counts as the widest), then id for stability. Pure.
 */
export function heldForAdminChoice<T extends { id: string; row: { confidence: number }; verdict: { gapPP?: number | null } }>(drafts: readonly T[]): T | null {
  return [...drafts].sort((a, b) => b.row.confidence - a.row.confidence || (a.verdict.gapPP ?? Infinity) - (b.verdict.gapPP ?? Infinity) || a.id.localeCompare(b.id))[0] ?? null;
}
