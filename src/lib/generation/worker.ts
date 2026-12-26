import { quotaExperimentConfig, paidDailyAttempts } from "@/lib/vipQuotaExperiment";
import { reserveExtraAttempt, runExtraAttempt } from "@/lib/vipQuotaExperimentStore";
import { loadVipPremiumAttempts, vipPremiumQuotaRemaining } from "@/lib/vipPremiumPipeline";
import { attemptsByKickoffDay } from "@/lib/vipPremiumOverlay";
/**
 * The scheduled generation run.
 *
 * Deliberately not a job-queue worker. At the target of 50-100 predictions a
 * day — roughly four fixtures an hour — throughput is a non-issue, and the
 * machinery a real queue brings (brokers, visibility timeouts, competing
 * consumers) would be infrastructure with no matching constraint. What this
 * actually needs is narrower and is what the code below provides:
 *
 *   - single-flight, so two overlapping cron pokes cannot double-generate;
 *   - a per-fixture ledger, so failures back off and eventually dead-letter;
 *   - a soft deadline, so a run ends cleanly inside the platform's function
 *     limit and the next one resumes rather than dying mid-fixture.
 *
 * Nothing here publishes. Every prediction produced lands PENDING_REVIEW for a
 * human reviewer, exactly as manual generation does, at any confidence and in
 * any category.
 */

import { randomUUID } from "crypto";
import { startCutoffMsForCategories, loadComboDayPools, REGULAR_COMBO_INTENT } from "@/lib/doublesTargeting";
import { adaptiveComboTarget, planComboAllocation, type DayPoolEntry } from "@/lib/comboQuota";
import { lagosDateKey } from "@/lib/lagosDate";

import { prisma } from "@/lib/prisma";
import { generateAndPersistPrediction } from "@/lib/ai/generate";
import { batchLookahead, isBatchPending, syncModelBatches } from "@/lib/ai/modelBatch";
import { EARLY_FREE_GENERATION_INTENT } from "@/lib/ai/generationRisk";
import { findKickoffMismatches, formatKickoffMismatches, type KickoffMismatch } from "@/lib/generation/kickoffAssert";
import { getUsageSnapshot } from "@/lib/football/usage";
import {
  nextAttemptAt,
  MAX_GENERATION_ATTEMPTS,
  type Candidate,
} from "@/lib/generation/selector";
import { assessCoverage, selectQueuedCandidates } from "@/lib/generation/queue";
import { PAID_PRIORITY_RESERVE, withPaidPriority } from "@/lib/football/usage";
import { isProviderOutage, isFootballEvidenceUnavailable, ledgerFailureUpdate } from "@/lib/generation/failurePolicy";
import { excludedLeagueIds, type CoverageMode } from "@/lib/generation/coverage";
import { coverageRollout, laneCompetitionIds } from "@/lib/generation/competitionEligibility";
import type { GenerationTier } from "@/lib/leagues";
import { GOALS_INTENT, GOALS_PERSISTED_CATEGORIES, GOALS_RUN_LIMIT, type GoalsPlan } from "@/lib/goalsGeneration";
import { autoPublishGoalsPrediction, backOffGoalsFixture, selectGoalsTargets } from "@/lib/goalsPipeline";
import { COMBO_PASS_RUN_LIMIT, backOffComboFixture, comboPassMayFetch, comboPassMode, selectComboTargets, type ComboPlan } from "@/lib/comboPass";
import { doublesQuotaRemaining } from "@/lib/doublesTargeting";
import { BANKER_PASS_INTENT, BANKER_PASS_RUN_LIMIT, backOffBankerFixture, bankerPassMode, selectBankerTargets, settleBankerDraft, type BankerPlan } from "@/lib/bankerPass";
import { VIP_PREMIUM_INTENT, VIP_PREMIUM_RUN_LIMIT_MAX, paidRunLimit } from "@/lib/vipPremiumOverlay";
import { backOffVipPremiumFixture, existingPicksOnFixture, selectVipPremiumTargets, type TargetSelection } from "@/lib/vipPremiumPipeline";
import { EUROPEAN_CLUB_INTENT, EUROPEAN_LANE_POLICY } from "@/lib/europeanClubs";
import {
  backOffLaneFixture,
  judgeAndArchiveLaneDrafts,
  selectLaneTarget,
  sweepEuropeanLaneIfDue,
  type LaneJudgementReport,
  type LaneSelection,
  type LaneSweepReport,
} from "@/lib/europeanClubsPipeline";

/**
 * Lease key for the generation run. A row id in AppLock, not a lock manager.
 *
 * This used to be a Postgres advisory lock, which does not survive contact with
 * a connection pooler. Every connection here goes through Neon's pgbouncer in
 * transaction pooling mode, and that breaks session-scoped advisory locks in
 * both directions at once — measured against production, not theorised:
 *
 *   - the lock lands on a pgbouncer backend, and the later unlock is routed to
 *     whichever backend is free, which is usually a different one. The unlock
 *     silently no-ops and the lock is stranded on an idle backend until the
 *     compute recycles. Every later run then fails to acquire and reports
 *     "already in progress" for hours.
 *   - worse, two independent clients get multiplexed onto the SAME backend, and
 *     pg_try_advisory_lock is re-entrant per session, so BOTH return true. The
 *     guard fails open exactly when it is supposed to bite.
 *
 * pg_try_advisory_xact_lock does not rescue this. It releases at the end of its
 * transaction, and each query here is its own implicit transaction, so the lock
 * is gone before the next statement runs — no exclusion at all beyond a single
 * SELECT. Holding one run's worth of work inside a single transaction is not an
 * option either: a run lasts minutes and spends most of it awaiting a model.
 *
 * A lease is plain rows. It does not care which backend a statement lands on,
 * and it expires by wall clock, so a run killed mid-flight heals itself.
 */
const LOCK_KEY = "generation-run";

/**
 * How long a claimed lease stays valid.
 *
 * Must exceed the platform's hard function timeout (300s), or a still-running
 * run could have its lease stolen and a second run would start alongside it.
 * Must also be short enough that a killed run's lease clears on its own well
 * inside the 3-hourly schedule. Six minutes satisfies both.
 */
const LEASE_TTL_MS = 6 * 60_000;

/**
 * Stop claiming new fixtures past this much elapsed time.
 *
 * Vercel's limit on this plan is 300s. Stopping at 240 leaves room for the
 * fixture in flight to finish and for the ledger writes to land, so a run ends
 * by choice rather than by being killed — the difference between "resumable"
 * and "lost the last fixture's state".
 */
const SOFT_DEADLINE_MS = 22_000;

/** Below this remaining daily api-football budget the run stops early rather than starting work it can't finish. */
const BASE_QUOTA_HEADROOM = 200;
/**
 * Ordinary and Goals runs stop this far from the ceiling: their usual headroom
 * plus the paid reserve, which their calls may not spend (usage.ts), so they
 * stand down cleanly instead of starting and having every call refused.
 */
const MIN_QUOTA_HEADROOM = BASE_QUOTA_HEADROOM + PAID_PRIORITY_RESERVE;
/** The paid pass runs inside the reserve; one run needs ≤12 odds calls and a few context calls. */
export const PAID_PASS_MIN_QUOTA_HEADROOM = 30;

export type RunReport = {
  ok: boolean;
  reason?: string;
  claimed: number;
  succeeded: number;
  failed: number;
  abandoned: number;
  predictionsCreated: number;
  /** How the digest was assembled across the run — the cache-effectiveness signal. */
  cacheHits: number;
  fetches: number;
  apiCallsSpent: number;
  discoveryCalls: number;
  quotaRemaining: number;
  elapsedMs: number;
  results: Array<{ fixture: string; kickoff: string; ok: boolean; predictions?: number; error?: string; terminal?: boolean; deferred?: boolean }>;
  /** Fixtures whose model call is queued for a half-price batch (src/lib/ai/modelBatch.ts): collected on a later run, not failures. */
  deferred?: number;
  /**
   * Rows written with a kickoff that disagrees with the candidate they came
   * from. Expected to be empty on every run — a non-empty array means the
   * historical 60-120min divergence has recurred, and the run log carries the
   * per-row detail. See src/lib/generation/kickoffAssert.ts.
   */
  kickoffMismatches: KickoffMismatch[];
  /** The competition scope an ordinary run generated within. Absent on targeted runs. */
  coverage?: { mode: CoverageMode; higherTierCount: number; allowedTiers: GenerationTier[] };
  /** Per kickoff day: the adaptive combo target and how this run split its fixtures. Ordinary runs only. */
  comboPlan?: {
    dailyRemainingBefore: number;
    days: Record<string, { eligible: number; target: number; combosBefore: number; combos: number; singles: number }>;
  };
};

/**
 * Single-flight guard. Returns a holder token, or null when a live run holds
 * the lease.
 *
 * One statement, so it is atomic without a transaction: the INSERT wins if no
 * row exists, and the ON CONFLICT ... WHERE only fires when the existing lease
 * has already expired. Two racing runs therefore cannot both get a row back —
 * the loser's conflict clause finds an unexpired lease and updates nothing.
 */
async function acquireLock(now: Date): Promise<string | null> {
  const holder = randomUUID();
  const expiresAt = new Date(now.getTime() + LEASE_TTL_MS);
  const rows = await prisma.$queryRaw<Array<{ holder: string }>>`
    INSERT INTO "AppLock" ("key", "holder", "acquiredAt", "expiresAt")
    VALUES (${LOCK_KEY}, ${holder}, ${now}, ${expiresAt})
    ON CONFLICT ("key") DO UPDATE
      SET "holder" = EXCLUDED."holder",
          "acquiredAt" = EXCLUDED."acquiredAt",
          "expiresAt" = EXCLUDED."expiresAt"
      WHERE "AppLock"."expiresAt" <= ${now}
    RETURNING "holder"
  `;
  if (rows[0]?.holder !== holder) return null;
  // Collect finished batch answers before the run plans, so this run uses them.
  await syncModelBatches();
  return holder;
}

/** A call queued for a half-price batch: not a failure, no back-off; a later run collects it. */
function markDeferred(report: RunReport, fixture: string, kickoff: string): void {
  report.deferred = (report.deferred ?? 0) + 1;
  report.results.push({ fixture, kickoff, ok: false, deferred: true, error: "queued for a batch; collected on a later run" });
}

/**
 * Release our own lease and nobody else's.
 *
 * The holder check matters in the one case the TTL is meant to cover: if this
 * run overran its lease and another run legitimately took over, this delete
 * must not remove the new holder's claim on the way out.
 */
async function releaseLock(holder: string): Promise<void> {
  // Send what this run queued now rather than at the next run.
  await syncModelBatches();
  await prisma.$executeRaw`DELETE FROM "AppLock" WHERE "key" = ${LOCK_KEY} AND "holder" = ${holder}`.catch(() => {});
}

/**
 * Record the outcome of one fixture in the ledger.
 *
 * Uses upsert on the unique matchKey, which is also what makes the whole run
 * idempotent: a fixture can only ever have one ledger row, so a repeated or
 * concurrent run converges rather than duplicating.
 */
async function recordAttempt(
  c: Candidate,
  outcome: { ok: true; predictionIds: string[] } | { ok: false; error: string; outage?: boolean; evidenceUnavailable?: boolean },
): Promise<{ terminal: boolean }> {
  const attempts = c.priorAttempts + 1;
  const now = new Date();

  if (outcome.ok) {
    const data = {
      fixtureApiId: c.fixtureApiId,
      leagueApiId: c.leagueApiId,
      homeTeam: c.homeTeam,
      awayTeam: c.awayTeam,
      kickoff: c.kickoff,
      status: "SUCCEEDED",
      attempts,
      lastError: null,
      lastAttemptAt: now,
      nextAttemptAt: null,
      predictionIds: outcome.predictionIds,
    };
    await prisma.generationAttempt.upsert({ where: { matchKey: c.matchKey }, create: { matchKey: c.matchKey, ...data }, update: data });
    return { terminal: true };
  }

  // Retries spent — dead-letter it. The row stays visible in the admin panel so
  // a permanently broken fixture is something you can see, not something that
  // silently stopped happening. A provider-wide outage is not the fixture's
  // fault and does not count (src/lib/generation/failurePolicy.ts).
  const policy = ledgerFailureUpdate(c.priorAttempts, !!outcome.outage, now, !!outcome.evidenceUnavailable);
  const status = policy.status;
  const data = {
    fixtureApiId: c.fixtureApiId,
    leagueApiId: c.leagueApiId,
    homeTeam: c.homeTeam,
    awayTeam: c.awayTeam,
    kickoff: c.kickoff,
    status,
    attempts: policy.attempts,
    lastError: `${outcome.outage ? "Provider outage, retry not counted: " : outcome.evidenceUnavailable ? "Evidence pending, retry not counted: " : ""}${outcome.error}`.slice(0, 500),
    lastAttemptAt: now,
    nextAttemptAt: policy.nextAttemptAt,
  };
  await prisma.generationAttempt.upsert({ where: { matchKey: c.matchKey }, create: { matchKey: c.matchKey, ...data }, update: data });
  return { terminal: status === "ABANDONED" };
}

export async function runGeneration(opts: {
  authorId: string;
  categories: string[];
  /** Recorded on AIJob.prompt so daily quotas can count attempts by intent. */
  intent?: string;
  leagueApiIds?: number[];
  /** Explicit fixture allow-list — used by price-first Bet of the Day targeting. */
  matchKeys?: string[];
  limit: number;
  now?: Date;
  /**
   * Ordinary scheduled runs: decide combo vs single per fixture from its
   * kickoff day (see src/lib/comboQuota.ts). `dailyRemaining` is what is left
   * of DOUBLES_DAILY_QUOTA today; `comboCategories` are the explicitly
   * requested categories an assembled double is also tagged with.
   */
  adaptiveCombo?: { dailyRemaining: number; comboCategories: string[] };
}): Promise<RunReport> {
  const startedAt = Date.now();
  const empty = (reason: string, quotaRemaining = 0): RunReport => ({
    ok: false, reason, claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
    cacheHits: 0, fetches: 0, apiCallsSpent: 0, discoveryCalls: 0, quotaRemaining,
    elapsedMs: Date.now() - startedAt, results: [], kickoffMismatches: [],
  });

  const holder = await acquireLock(opts.now ?? new Date());
  if (!holder) return empty("another generation run is already in progress");

  try {
    const usage = await getUsageSnapshot();
    // Dedicated early FREE analysis is cache-only and spends ZERO football-API
    // requests; it may continue even after the paid quota reserve is reached.
    if (opts.intent !== EARLY_FREE_GENERATION_INTENT && usage.remaining < MIN_QUOTA_HEADROOM) {
      return empty(`api-football daily budget nearly exhausted (${usage.remaining} left)`, usage.remaining);
    }

    // Adaptive competition scope. Only for ORDINARY runs: a targeted run
    // (explicit fixtures or leagues, e.g. the paid pass or an admin request)
    // already chose its scope. The decision is re-read every run, so when
    // CORE+SECONDARY is healthy again, fallback rows queued on a thin day stop
    // being generated without anyone switching a mode off. It is a DB read
    // only, and fails open to the previous (unscoped) behaviour.
    let coverage: RunReport["coverage"];
    let excludeLeagueApiIds: number[] | undefined;
    if (!opts.matchKeys && !opts.leagueApiIds?.length) {
      try {
        const decision = await assessCoverage(opts.now ?? new Date());
        // The evaluation lane's competitions stay selectable on healthy days only
        // when COVERAGE_ROLLOUT=on (generation/evaluationLane.ts).
        excludeLeagueApiIds = excludedLeagueIds(decision, { laneAllowed: coverageRollout() === "on" ? laneCompetitionIds() : [] });
        coverage = { mode: decision.mode, higherTierCount: decision.higherTierCount, allowedTiers: decision.allowedTiers };
      } catch (error) {
        console.error("[generation] coverage assessment failed; running unscoped", error);
      }
    }

    const candidates = await selectQueuedCandidates({ now: opts.now, limit: opts.limit + batchLookahead(), leagueApiIds: opts.leagueApiIds, matchKeys: opts.matchKeys, excludeLeagueApiIds, cacheOnly: opts.intent === EARLY_FREE_GENERATION_INTENT });

    const report: RunReport = {
      ok: true, claimed: candidates.length, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
      cacheHits: 0, fetches: 0, apiCallsSpent: 0, discoveryCalls: 0,
      quotaRemaining: usage.remaining, elapsedMs: 0, results: [], kickoffMismatches: [],
      ...(coverage ? { coverage } : {}),
    };

    // Adaptive combo share (ordinary runs only). Whether each fixture is a
    // combo is decided from its own kickoff day's pool by planComboAllocation:
    // the day's adaptiveComboTarget, spread across the day's ranked fixtures
    // rather than handed to whichever are claimed first, within the
    // per-creation-day spend ceiling. If the pools cannot be read the run
    // generates singles only: the failure mode is fewer combos, never a
    // combo-dominated day.
    let comboPools: Map<string, DayPoolEntry[]> | null = null;
    let comboBudget = opts.adaptiveCombo?.dailyRemaining ?? 0;
    if (opts.adaptiveCombo && comboBudget > 0) {
      try {
        comboPools = await loadComboDayPools(opts.now ?? new Date(), excludeLeagueApiIds ?? []);
      } catch (error) {
        console.error("[generation] combo pools unavailable; generating singles only", error);
      }
    }
    if (opts.adaptiveCombo) report.comboPlan = { dailyRemainingBefore: comboBudget, days: {} };

    for (const c of candidates) {
      // Fixtures waiting on a batch answer do not use the run's limit.
      if (report.succeeded + report.failed + report.abandoned >= opts.limit) break;
      // Combo or single, decided per fixture from its own kickoff day.
      let intent = opts.intent;
      let comboCategories: string[] | undefined;
      if (opts.adaptiveCombo && report.comboPlan) {
        const day = lagosDateKey(c.kickoff);
        const pool = comboPools?.get(day) ?? [];
        const plan = (report.comboPlan.days[day] ??= {
          eligible: pool.length,
          target: adaptiveComboTarget(pool.length),
          combosBefore: pool.filter((e) => e.generated && e.combo).length,
          combos: 0,
          singles: 0,
        });
        const candidate = { matchKey: c.matchKey, leagueApiId: c.leagueApiId, kickoff: c.kickoff };
        if (comboPools && planComboAllocation({ pool, candidate, dailyRemaining: comboBudget })) {
          intent = REGULAR_COMBO_INTENT;
          comboCategories = opts.adaptiveCombo.comboCategories;
        }
        // Stop claiming new work rather than risk being killed mid-fixture.
        // Doubles cost about twice a normal fixture, so they get a tighter
        // cutoff derived from cron-job.org's 30s ceiling.
        if (Date.now() - startedAt >= startCutoffMsForCategories(opts.categories, SOFT_DEADLINE_MS, intent)) {
          report.reason = "soft deadline reached — remaining fixtures deferred to the next run";
          break;
        }
        // Recorded at claim, before generation: quotas count attempts, and a
        // failed job still spends its slot. Marking the fixture generated in
        // the pool is what the next decision in this run reads.
        const isCombo = intent === REGULAR_COMBO_INTENT;
        const entry = pool.find((e) => e.matchKey === c.matchKey);
        if (entry) Object.assign(entry, { generated: true, combo: isCombo });
        else if (comboPools) comboPools.set(day, [...pool, { ...candidate, generated: true, combo: isCombo }]);
        if (isCombo) {
          comboBudget--;
          plan.combos++;
        } else {
          plan.singles++;
        }
      } else if (Date.now() - startedAt >= startCutoffMsForCategories(opts.categories, SOFT_DEADLINE_MS, intent)) {
        // Stop claiming new work rather than risk being killed mid-fixture. The
        // remaining candidates are simply re-derived next run.
        report.reason = "soft deadline reached — remaining fixtures deferred to the next run";
        break;
      }

      const label = `${c.homeTeam} vs ${c.awayTeam}`;
      try {
        const { predictions, combo, sources } = await generateAndPersistPrediction({ batchable: true,
          home: c.homeTeam,
          away: c.awayTeam,
          league: c.leagueName,
          leagueApiId: c.leagueApiId,
          kickoff: c.kickoff.toISOString(),
          round: c.round,
          categories: opts.categories,
          intent,
          ...(comboCategories ? { comboCategories } : {}),
          authorId: opts.authorId,
          // The fixture list already carried these — passing them through is
          // what removes the two searchTeam calls per fixture.
          homeTeamApiId: c.homeTeamApiId,
          awayTeamApiId: c.awayTeamApiId,
          // Same discovery row that fills GenerationAttempt.fixtureApiId. This
          // is what lets settlement resolve by id and stops a rescheduled
          // fixture from being re-generated under a new matchKey.
          fixtureApiId: c.fixtureApiId,
        });

        for (const s of [sources.homeTeam, sources.awayTeam, sources.standings, sources.h2h]) {
          if (s === "cache") report.cacheHits++;
          else if (s === "fetched") report.fetches++;
        }
        report.apiCallsSpent += sources.apiCalls;
        report.succeeded++;
        report.predictionsCreated += predictions.length + (combo ? 1 : 0);

        const predictionIds = [...predictions.map((p) => p.id), ...(combo ? [combo.predictionId] : [])];

        // Assert the rows we just wrote actually carry the candidate's kickoff.
        // recordAttempt below stores c.kickoff, and historically those two
        // disagreed by 60-120min in the same run without anything noticing —
        // see src/lib/generation/kickoffAssert.ts. Read back rather than trust
        // the in-memory value, because the point is to verify what LANDED.
        const written = await prisma.prediction.findMany({
          where: { id: { in: predictionIds } },
          select: { id: true, kickoff: true },
        });
        const mismatches = findKickoffMismatches(c.kickoff, written);
        if (mismatches.length) {
          report.kickoffMismatches.push(...mismatches);
          // Loud, and never fatal: the prediction itself is fine, its timestamp
          // is not, and failing the run would throw away good work.
          console.error(formatKickoffMismatches(label, mismatches));
        }

        await recordAttempt(c, { ok: true, predictionIds });
        report.results.push({ fixture: label, kickoff: c.kickoff.toISOString(), ok: true, predictions: predictionIds.length });
      } catch (err: any) {
        if (isBatchPending(err)) { markDeferred(report, label, c.kickoff.toISOString()); continue; }
        const message = err?.message ?? String(err);
        const outage = isProviderOutage(err);
        const evidenceUnavailable = isFootballEvidenceUnavailable(err);
        const { terminal } = await recordAttempt(c, { ok: false, error: message, outage, evidenceUnavailable });
        if (terminal) report.abandoned++;
        else report.failed++;
        report.results.push({ fixture: label, kickoff: c.kickoff.toISOString(), ok: false, error: message, terminal });
        // Every provider is down: the next fixture would fail the same way.
        // Stop here; queued fixtures keep their state and are retried later.
        if (outage) {
          report.reason = "every model provider failed — run stopped; fixtures retried in 60 minutes without spending a retry";
          break;
        }
      }
    }

    report.quotaRemaining = (await getUsageSnapshot()).remaining;
    report.elapsedMs = Date.now() - startedAt;
    return report;
  } finally {
    await releaseLock(holder);
  }
}

export type GoalsRunReport = RunReport & {
  goals: {
    stoodDown: string | null;
    considered: number;
    skipped: GoalsPlan["skipped"];
    spentTodayBefore: number;
    attemptsByKickoffDay: Record<string, number>;
    targets: Array<{ fixture: string; kickoff: string; league: string }>;
    picks: Array<{ fixture: string; pick: string; confidence: number; published: boolean; publishBlocks: string[] }>;
    published: number;
    heldForReview: number;
    rejectedDrafts: Array<{ fixture: string; marketType: string; selection: unknown; confidence: number; reason: string }>;
  };
};

/**
 * The dedicated Goals pass. See src/lib/goalsGeneration.ts for why it is
 * additive: it only targets fixtures ordinary generation has already covered,
 * so it neither competes for nor consumes the ledger's PENDING fixtures.
 *
 * Shares the generation-run lease, so a Goals run and an ordinary run can never
 * overlap — whichever fires second stands down with "already in progress",
 * exactly as two overlapping ordinary pokes do. It does NOT touch the ledger:
 * each target's GenerationAttempt row stays as ordinary generation left it
 * (SUCCEEDED, with ordinary generation's own predictionIds). Its attempt record
 * is the Goals-intent AIJob, plus an AppLock backoff when a run throws before
 * one is written.
 */
export async function runGoalsGeneration(opts: { authorId: string; limit?: number; now?: Date }): Promise<GoalsRunReport> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const goals: GoalsRunReport["goals"] = {
    stoodDown: null, considered: 0, skipped: {}, spentTodayBefore: 0, attemptsByKickoffDay: {}, targets: [], picks: [], rejectedDrafts: [],
    published: 0, heldForReview: 0,
  };
  const base: RunReport = {
    ok: true, claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
    cacheHits: 0, fetches: 0, apiCallsSpent: 0, discoveryCalls: 0, quotaRemaining: 0,
    elapsedMs: 0, results: [], kickoffMismatches: [],
  };

  const holder = await acquireLock(now);
  if (!holder) return { ...base, ok: false, reason: "another generation run is already in progress", elapsedMs: Date.now() - startedAt, goals };

  try {
    const usage = await getUsageSnapshot();
    base.quotaRemaining = usage.remaining;
    if (usage.remaining < MIN_QUOTA_HEADROOM) {
      return { ...base, ok: false, reason: `api-football daily budget nearly exhausted (${usage.remaining} left)`, elapsedMs: Date.now() - startedAt, goals };
    }

    const runLimit = Math.min(opts.limit ?? GOALS_RUN_LIMIT, GOALS_RUN_LIMIT);
    const plan = await selectGoalsTargets(now, runLimit + batchLookahead());
    Object.assign(goals, {
      stoodDown: plan.stoodDown,
      considered: plan.considered,
      skipped: plan.skipped,
      spentTodayBefore: plan.spentToday,
      attemptsByKickoffDay: plan.attemptsByKickoffDay,
      targets: plan.targets.map((t) => ({ fixture: `${t.homeTeam} vs ${t.awayTeam}`, kickoff: t.kickoff.toISOString(), league: t.leagueName })),
    });
    base.claimed = plan.targets.length;

    for (const t of plan.targets) {
      if (base.succeeded + base.failed >= runLimit) break; // waiting fixtures do not use the limit
      if (Date.now() - startedAt >= SOFT_DEADLINE_MS) {
        base.reason = "soft deadline reached — remaining fixtures deferred to the next run";
        break;
      }
      const label = `${t.homeTeam} vs ${t.awayTeam}`;
      try {
        const { predictions, sources, goalsRejections } = await generateAndPersistPrediction({ batchable: true,
          home: t.homeTeam,
          away: t.awayTeam,
          league: t.leagueName,
          leagueApiId: t.leagueApiId,
          kickoff: t.kickoff.toISOString(),
          round: t.round,
          // Drives risk calibration only; generate.ts persists GOALS alone for this intent.
          categories: [...GOALS_PERSISTED_CATEGORIES],
          intent: GOALS_INTENT,
          authorId: opts.authorId,
          homeTeamApiId: t.homeTeamApiId,
          awayTeamApiId: t.awayTeamApiId,
          fixtureApiId: t.fixtureApiId,
        });
        for (const s of [sources.homeTeam, sources.awayTeam, sources.standings, sources.h2h]) {
          if (s === "cache") base.cacheHits++;
          else if (s === "fetched") base.fetches++;
        }
        base.apiCallsSpent += sources.apiCalls;
        base.succeeded++;
        base.predictionsCreated += predictions.length;
        // Publish only what clears the full Goals gate, re-checked against the
        // row as persisted and the fixture as it stands now. Anything else
        // stays PENDING_REVIEW for a human. Generation has already thrown on
        // any validation failure, so a row reaching here passed those.
        for (const p of predictions) {
          const { published, blocks } = await autoPublishGoalsPrediction(p.id, opts.authorId);
          if (published) goals.published++;
          else goals.heldForReview++;
          goals.picks.push({ fixture: label, pick: p.pick, confidence: p.confidence, published, publishBlocks: blocks });
        }
        for (const r of goalsRejections) goals.rejectedDrafts.push({ fixture: label, ...r });

        const written = await prisma.prediction.findMany({ where: { id: { in: predictions.map((p) => p.id) } }, select: { id: true, kickoff: true } });
        const mismatches = findKickoffMismatches(t.kickoff, written);
        if (mismatches.length) {
          base.kickoffMismatches.push(...mismatches);
          console.error(formatKickoffMismatches(label, mismatches));
        }
        base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: true, predictions: predictions.length });
      } catch (err: any) {
        if (isBatchPending(err)) { markDeferred(base, label, t.kickoff.toISOString()); continue; }
        const message = err?.message ?? String(err);
        await backOffGoalsFixture(t.fixtureApiId, now);
        base.failed++;
        base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: false, error: message });
      }
    }

    base.quotaRemaining = (await getUsageSnapshot()).remaining;
    return { ...base, elapsedMs: Date.now() - startedAt, goals };
  } finally {
    await releaseLock(holder);
  }
}

export type BankerPassRunReport = RunReport & {
  bankerPass: {
    stoodDown: string | null; considered: number; skipped: BankerPlan["skipped"]; spentTodayBefore: number;
    targets: Array<{ fixture: string; kickoff: string; league: string; marketSignal: number }>;
    drafts: Array<{ fixture: string; pick: string; confidence: number; outcome: string; blocks: string[] }>;
    published: number; held: number; archived: number;
  };
};

/**
 * The Banker pass (src/lib/bankerPass.ts): the regular engine's own, fresh-
 * evidence assessment of fixtures the early lane alone covered, published to
 * Banker only when it clears the floor. Runs when an ordinary run finds nothing
 * to generate. Shares the generation-run lease; never writes the ledger. Its
 * attempt record is the BANKER_PASS-intent AIJob, plus an AppLock backoff when
 * a run throws before one is written.
 */
export async function runBankerPass(opts: { authorId: string; now?: Date }): Promise<BankerPassRunReport> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const bankerPass: BankerPassRunReport["bankerPass"] = { stoodDown: null, considered: 0, skipped: {}, spentTodayBefore: 0, targets: [], drafts: [], published: 0, held: 0, archived: 0 };
  const base: RunReport = {
    ok: true, claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
    cacheHits: 0, fetches: 0, apiCallsSpent: 0, discoveryCalls: 0, quotaRemaining: 0, elapsedMs: 0, results: [], kickoffMismatches: [],
  };
  if (bankerPassMode() === "off") return { ...base, elapsedMs: 0, bankerPass: { ...bankerPass, stoodDown: "BANKER_PASS_MODE=off" } };
  const holder = await acquireLock(now);
  if (!holder) return { ...base, ok: false, reason: "another generation run is already in progress", elapsedMs: Date.now() - startedAt, bankerPass };
  try {
    const usage = await getUsageSnapshot();
    base.quotaRemaining = usage.remaining;
    if (usage.remaining < MIN_QUOTA_HEADROOM) {
      return { ...base, ok: false, reason: `api-football daily budget nearly exhausted (${usage.remaining} left)`, elapsedMs: Date.now() - startedAt, bankerPass };
    }
    const plan = await selectBankerTargets(now, BANKER_PASS_RUN_LIMIT + batchLookahead());
    Object.assign(bankerPass, { stoodDown: plan.stoodDown, considered: plan.considered, skipped: plan.skipped, spentTodayBefore: plan.spentToday,
      targets: plan.targets.map((t) => ({ fixture: `${t.homeTeam} vs ${t.awayTeam}`, kickoff: t.kickoff.toISOString(), league: t.leagueName, marketSignal: Math.round(t.marketSignal * 10) / 10 })) });
    base.claimed = plan.targets.length;
    for (const t of plan.targets) {
      if (base.succeeded + base.failed >= BANKER_PASS_RUN_LIMIT) break; // waiting fixtures do not use the limit
      const label = `${t.homeTeam} vs ${t.awayTeam}`;
      try {
        const { predictions, sources } = await generateAndPersistPrediction({ batchable: true,
          home: t.homeTeam, away: t.awayTeam, league: t.leagueName, leagueApiId: t.leagueApiId,
          kickoff: t.kickoff.toISOString(), round: t.round,
          // The Banker route (legacy calibration, BANKER prompt tier); persisted to BANKER only.
          categories: ["BANKER"], intent: BANKER_PASS_INTENT, authorId: opts.authorId,
          homeTeamApiId: t.homeTeamApiId, awayTeamApiId: t.awayTeamApiId, fixtureApiId: t.fixtureApiId,
        });
        for (const src of [sources.homeTeam, sources.awayTeam, sources.standings, sources.h2h]) {
          if (src === "cache") base.cacheHits++; else if (src === "fetched") base.fetches++;
        }
        base.apiCallsSpent += sources.apiCalls;
        base.succeeded++;
        base.predictionsCreated += predictions.length;
        for (const p of predictions) {
          const settled = await settleBankerDraft(p.id, opts.authorId, new Date());
          bankerPass[settled.outcome === "published" ? "published" : settled.outcome === "archived" ? "archived" : "held"]++;
          bankerPass.drafts.push({ fixture: label, pick: p.pick, confidence: p.confidence, outcome: settled.outcome, blocks: settled.blocks });
        }
        base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: true, predictions: predictions.length });
      } catch (err: any) {
        if (isBatchPending(err)) { markDeferred(base, label, t.kickoff.toISOString()); continue; }
        await backOffBankerFixture(t.fixtureApiId, now);
        base.failed++;
        base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: false, error: err?.message ?? String(err) });
      }
    }
    base.quotaRemaining = (await getUsageSnapshot()).remaining;
    return { ...base, elapsedMs: Date.now() - startedAt, bankerPass };
  } finally {
    await releaseLock(holder);
  }
}

export type ComboPassRunReport = RunReport & {
  comboPass: {
    stoodDown: string | null; considered: number; skipped: ComboPlan["skipped"]; dayTargets: ComboPlan["dayTargets"];
    target: { fixture: string; kickoff: string; league: string } | null; cacheOnly: boolean | null;
    combo: { fixture: string; pick: string; ceiling: number } | null;
  };
};

/**
 * The combo pass (src/lib/comboPass.ts): a same-game combo for a fixture the
 * early lane alone covered, built by the existing REGULAR_COMBO job from cached
 * evidence unless the day's budget has room. Goes to Combo Bets for review like
 * every regular combo. Shares the generation-run lease; never writes the ledger.
 */
export async function runComboPass(opts: { authorId: string; now?: Date }): Promise<ComboPassRunReport> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const comboPass: ComboPassRunReport["comboPass"] = { stoodDown: null, considered: 0, skipped: {}, dayTargets: {}, target: null, cacheOnly: null, combo: null };
  const base: RunReport = {
    ok: true, claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
    cacheHits: 0, fetches: 0, apiCallsSpent: 0, discoveryCalls: 0, quotaRemaining: 0, elapsedMs: 0, results: [], kickoffMismatches: [],
  };
  if (comboPassMode() === "off") return { ...base, comboPass: { ...comboPass, stoodDown: "COMBO_PASS_MODE=off" } };
  const remainingSpend = await doublesQuotaRemaining(now);
  if (remainingSpend <= 0) return { ...base, comboPass: { ...comboPass, stoodDown: "daily combo spend ceiling reached" } };
  const holder = await acquireLock(now);
  if (!holder) return { ...base, ok: false, reason: "another generation run is already in progress", elapsedMs: Date.now() - startedAt, comboPass };
  try {
    const usage = await getUsageSnapshot();
    base.quotaRemaining = usage.remaining;
    const plan = await selectComboTargets(now, COMBO_PASS_RUN_LIMIT);
    Object.assign(comboPass, { considered: plan.considered, skipped: plan.skipped, dayTargets: plan.dayTargets });
    const t = plan.targets[0];
    if (!t) return { ...base, elapsedMs: Date.now() - startedAt, comboPass: { ...comboPass, stoodDown: "no early-covered fixture needs a combo" } };
    base.claimed = 1;
    const cacheOnly = !comboPassMayFetch(usage.remaining, PAID_PRIORITY_RESERVE);
    comboPass.target = { fixture: `${t.homeTeam} vs ${t.awayTeam}`, kickoff: t.kickoff.toISOString(), league: t.leagueName };
    comboPass.cacheOnly = cacheOnly;
    const label = `${t.homeTeam} vs ${t.awayTeam}`;
    try {
      const { predictions, combo, sources } = await generateAndPersistPrediction({
        home: t.homeTeam, away: t.awayTeam, league: t.leagueName, leagueApiId: t.leagueApiId,
        kickoff: t.kickoff.toISOString(), round: t.round,
        // FEATURED is calibration only; the combo and its legs go to Combo Bets alone.
        categories: ["FEATURED"], intent: REGULAR_COMBO_INTENT, comboCategories: [], comboPass: true,
        cacheOnlyEvidence: cacheOnly, authorId: opts.authorId,
        homeTeamApiId: t.homeTeamApiId, awayTeamApiId: t.awayTeamApiId, fixtureApiId: t.fixtureApiId,
      });
      for (const src of [sources.homeTeam, sources.awayTeam, sources.standings, sources.h2h]) {
        if (src === "cache") base.cacheHits++; else if (src === "fetched") base.fetches++;
      }
      base.apiCallsSpent += sources.apiCalls;
      base.succeeded++;
      base.predictionsCreated += predictions.length + (combo ? 1 : 0);
      comboPass.combo = combo ? { fixture: combo.fixture, pick: combo.pick, ceiling: combo.ceiling } : null;
      base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: true, predictions: predictions.length });
    } catch (err: any) {
      if (isBatchPending(err)) markDeferred(base, label, t.kickoff.toISOString());
      else {
        await backOffComboFixture(t.fixtureApiId, now);
        base.failed++;
        base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: false, error: err?.message ?? String(err) });
      }
    }
    base.quotaRemaining = (await getUsageSnapshot()).remaining;
    return { ...base, elapsedMs: Date.now() - startedAt, comboPass };
  } finally {
    await releaseLock(holder);
  }
}

export type EuropeanClubRunReport = RunReport & {
  europeanClubs: {
    /** Why nothing was generated this run, or null when a fixture was. */
    stoodDown: string | null;
    sweep: LaneSweepReport;
    selection: Omit<LaneSelection, "ordered" | "target"> & { eligible: number } | null;
    target: { fixture: string; league: string; kickoff: string; club: string; market: string; marketProbability: number; bookmakers: number } | null;
    judgement: LaneJudgementReport | null;
  };
};

/**
 * The European-club lane (src/lib/europeanClubs.ts): domestic league fixtures
 * of this season's main-stage UEFA clubs, in leagues outside the daily scope.
 *
 * Each poke does ONE of two things. When the sweep lease has expired it
 * refreshes the candidate list (2–3 by-date calls) and stops there, so a run
 * never pays for a sweep and a ~25s multi-market generation together.
 * Otherwise it takes the first stored candidate that clears the market value
 * gate, generates it, and judges the drafts: at most one survives, Market-
 * Confirmed, for human review; the rest are archived.
 *
 * Shares the generation-run lease with every other pass. Never writes the
 * GenerationAttempt ledger: its attempt record is the EUROPEAN_CLUB-intent
 * AIJob, plus an AppLock backoff when a run throws before one is written.
 */
export async function runEuropeanClubGeneration(opts: { authorId: string; now?: Date }): Promise<EuropeanClubRunReport> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const europeanClubs: EuropeanClubRunReport["europeanClubs"] = {
    stoodDown: null,
    sweep: { ran: false, skippedReason: null, dates: [], providerCalls: 0, fixturesInPayload: 0, clubs: 0, considered: 0, rejected: {}, candidates: [] },
    selection: null,
    target: null,
    judgement: null,
  };
  const base: RunReport = {
    ok: true, claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
    cacheHits: 0, fetches: 0, apiCallsSpent: 0, discoveryCalls: 0, quotaRemaining: 0,
    elapsedMs: 0, results: [], kickoffMismatches: [],
  };
  const done = (extra: Partial<RunReport> = {}): EuropeanClubRunReport => ({ ...base, ...extra, elapsedMs: Date.now() - startedAt, europeanClubs });

  const holder = await acquireLock(now);
  if (!holder) return done({ ok: false, reason: "another generation run is already in progress" });

  try {
    const usage = await getUsageSnapshot();
    base.quotaRemaining = usage.remaining;
    if (usage.remaining < EUROPEAN_LANE_POLICY.MIN_QUOTA_REMAINING) {
      europeanClubs.stoodDown = `api-football quota headroom too low (${usage.remaining} left, the lane needs ${EUROPEAN_LANE_POLICY.MIN_QUOTA_REMAINING})`;
      return done();
    }

    europeanClubs.sweep = await sweepEuropeanLaneIfDue(now);
    base.discoveryCalls = europeanClubs.sweep.providerCalls;
    base.apiCallsSpent += europeanClubs.sweep.providerCalls;
    if (europeanClubs.sweep.ran) {
      europeanClubs.stoodDown = `refreshed the candidate list (${europeanClubs.sweep.candidates.length} fixture${europeanClubs.sweep.candidates.length === 1 ? "" : "s"}); generation resumes next run`;
      base.quotaRemaining = (await getUsageSnapshot()).remaining;
      return done();
    }

    const selection = await selectLaneTarget(now);
    const { ordered, target, ...rest } = selection;
    europeanClubs.selection = { ...rest, eligible: ordered.length };
    base.apiCallsSpent += selection.oddsCalls;
    if (!target) {
      europeanClubs.stoodDown = selection.stoodDown;
      base.quotaRemaining = (await getUsageSnapshot()).remaining;
      return done();
    }

    const club = target.clubSides.map((s) => (s === "home" ? target.homeTeam : target.awayTeam)).join(" & ");
    europeanClubs.target = {
      fixture: `${target.homeTeam} vs ${target.awayTeam}`,
      league: target.leagueName,
      kickoff: target.kickoff,
      club,
      market: `${target.value.market}: ${target.value.value}`,
      marketProbability: Number(target.value.probability.toFixed(1)),
      bookmakers: target.value.bookmakers,
    };
    base.claimed = 1;

    // One fixture, no start cutoff: with a limit of one there is nothing after
    // it to protect, and a client that hangs up at 30s does not stop the work
    // (see DOUBLES_START_CUTOFF_MS). The lease prevents a duplicate alongside it.
    const label = `${target.homeTeam} vs ${target.awayTeam}`;
    try {
      const { predictions, sources } = await generateAndPersistPrediction({
        home: target.homeTeam,
        away: target.awayTeam,
        league: target.leagueName,
        leagueApiId: target.leagueApiId,
        kickoff: target.kickoff,
        round: target.round,
        // Calibration and destination exactly as an ordinary pick: a kept
        // draft is reviewed and published like any other FEATURED row.
        categories: ["FEATURED"],
        intent: EUROPEAN_CLUB_INTENT,
        authorId: opts.authorId,
        homeTeamApiId: target.homeTeamApiId,
        awayTeamApiId: target.awayTeamApiId,
        fixtureApiId: target.fixtureApiId,
      });
      for (const s of [sources.homeTeam, sources.awayTeam, sources.standings, sources.h2h]) {
        if (s === "cache") base.cacheHits++;
        else if (s === "fetched") base.fetches++;
      }
      base.apiCallsSpent += sources.apiCalls;
      base.succeeded++;

      const ids = predictions.map((p) => p.id);
      europeanClubs.judgement = await judgeAndArchiveLaneDrafts(ids, target.matchKey, new Date());
      base.predictionsCreated += europeanClubs.judgement.kept ? 1 : 0;

      const written = await prisma.prediction.findMany({ where: { id: { in: ids } }, select: { id: true, kickoff: true } });
      const mismatches = findKickoffMismatches(new Date(target.kickoff), written);
      if (mismatches.length) {
        base.kickoffMismatches.push(...mismatches);
        console.error(formatKickoffMismatches(label, mismatches));
      }
      base.results.push({ fixture: label, kickoff: target.kickoff, ok: true, predictions: europeanClubs.judgement.kept ? 1 : 0 });
      if (!europeanClubs.judgement.kept) europeanClubs.stoodDown = "generated, but no draft was Market-Confirmed; all drafts archived";
    } catch (err: any) {
      if (isBatchPending(err)) markDeferred(base, label, target.kickoff);
      else {
        const message = err?.message ?? String(err);
        await backOffLaneFixture(target.fixtureApiId, now);
        base.failed++;
        base.results.push({ fixture: label, kickoff: target.kickoff, ok: false, error: message });
      }
    }

    base.quotaRemaining = (await getUsageSnapshot()).remaining;
    return done();
  } finally {
    await releaseLock(holder);
  }
}

export type VipPremiumRunReport = RunReport & { vipPremium: Omit<TargetSelection, "targets"> & { targets: VipPremiumRunTarget[] } };
type VipPremiumRunTarget = { fixture: string; kickoff: string; market: string; selection: string; marketProbability: number; bookmakers: number; quoteAgeMinutes: number; lateAdd: boolean };

/**
 * The dedicated VIP/PREMIUM pass, as an overlay on covered fixtures. See
 * src/lib/vipPremiumOverlay.ts for why it no longer claims PENDING ledger rows.
 *
 * Shares the generation-run lease, so it can never overlap an ordinary or
 * Goals run. Odds are warmed inside the lease, before targeting. It does NOT
 * touch the ledger: each target's GenerationAttempt row stays exactly as
 * ordinary generation left it. Its attempt record is the VIP_PREMIUM-intent
 * AIJob, plus an AppLock backoff when a run throws before one is written.
 *
 * Generates drafts only. The odds gate (applyVipPremiumGate) runs after this,
 * in the same request, and decides what is promoted.
 */
/** The paid pass, with paid api-football priority (usage.ts withPaidPriority). */
export async function runVipPremiumGeneration(opts: { authorId: string; limit?: number; now?: Date }): Promise<VipPremiumRunReport> {
  return withPaidPriority(() => runVipPremiumGenerationInner(opts));
}

async function runVipPremiumGenerationInner(opts: { authorId: string; limit?: number; now?: Date }): Promise<VipPremiumRunReport> {
  const startedAt = Date.now();
  const now = opts.now ?? new Date();
  const vipPremium: VipPremiumRunReport["vipPremium"] = {
    targets: [], considered: 0, inScope: 0, freshlyPriced: 0, qualified: 0, oddsCalls: 0, warmed: 0, skipped: {},
    widened: false, coreFixtures: 0,
  };
  const base: RunReport = {
    ok: true, claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
    cacheHits: 0, fetches: 0, apiCallsSpent: 0, discoveryCalls: 0, quotaRemaining: 0,
    elapsedMs: 0, results: [], kickoffMismatches: [],
  };

  const holder = await acquireLock(now);
  if (!holder) return { ...base, ok: false, reason: "another generation run is already in progress", elapsedMs: Date.now() - startedAt, vipPremium };

  try {
    const usage = await getUsageSnapshot();
    base.quotaRemaining = usage.remaining;
    if (usage.remaining < PAID_PASS_MIN_QUOTA_HEADROOM) {
      return { ...base, ok: false, reason: `api-football daily budget nearly exhausted (${usage.remaining} left)`, elapsedMs: Date.now() - startedAt, vipPremium };
    }

    // Up to 3 attempts, only when 3+ qualified fixtures are waiting
    // (paidRunLimit); a thin queue keeps the old one-per-run behaviour.
    const selection = await selectVipPremiumTargets(now, VIP_PREMIUM_RUN_LIMIT_MAX + batchLookahead(), { warmOdds: true });
    const runLimit = Math.min(opts.limit ?? VIP_PREMIUM_RUN_LIMIT_MAX, paidRunLimit(selection.qualified));
    Object.assign(vipPremium, {
      ...selection,
      targets: selection.targets.map((t) => ({
        fixture: `${t.homeTeam} vs ${t.awayTeam}`,
        kickoff: t.kickoff.toISOString(),
        market: t.market,
        selection: t.selection,
        marketProbability: Number(t.marketProbability.toFixed(1)),
        bookmakers: t.bookmakers,
        quoteAgeMinutes: Math.round(t.quoteAgeMs / 60000),
        lateAdd: !!t.lateAdd,
      })),
    });
    base.claimed = selection.targets.length;
    base.apiCallsSpent += selection.oddsCalls;

    for (const t of selection.targets) {
      if (base.succeeded + base.failed >= runLimit) break; // waiting fixtures do not use the limit
      if (Date.now() - startedAt >= startCutoffMsForCategories(["FEATURED"], SOFT_DEADLINE_MS, VIP_PREMIUM_INTENT)) {
        base.reason = "soft deadline reached — remaining fixtures deferred to the next run";
        break;
      }
      const label = `${t.homeTeam} vs ${t.awayTeam}`;
      try {
        // Recheck under the run lease; the route's earlier count is only advisory.
        const experimentOn = !!selection.experiment || process.env.VIP_QUOTA_EXPERIMENT === "on";
        if (experimentOn && await vipPremiumQuotaRemaining() <= 0) { base.reason = "daily model-call spend cap reached"; break; }
        const attempts = experimentOn ? await loadVipPremiumAttempts() : [];
        if (attempts.some(a => a.fixtureApiId === t.fixtureApiId)) continue;
        const used = attemptsByKickoffDay(attempts).get(lagosDateKey(t.kickoff)) ?? 0;
        const config = quotaExperimentConfig();
        const extra = used >= paidDailyAttempts();
        if (extra && (!config || !selection.experiment?.quotas[lagosDateKey(t.kickoff)])) continue;
        if (extra && !await reserveExtraAttempt(t, config!, selection.experiment?.eligibleFixtures ?? [])) continue;
        const avoidPicks = await existingPicksOnFixture(t);
        const generate = () => generateAndPersistPrediction({ batchable: true,
          home: t.homeTeam,
          away: t.awayTeam,
          league: t.leagueName ?? "",
          leagueApiId: t.leagueApiId,
          kickoff: t.kickoff.toISOString(),
          round: t.round,
          // Calibration only, exactly as the pass always generated: FEATURED
          // under a paid-scope league routes to the VIP calibration. The gate
          // re-tags the one row it promotes and archives the rest.
          categories: ["FEATURED"],
          intent: VIP_PREMIUM_INTENT,
          // A different, lower-risk selection than what the fixture already
          // carries; the gate refuses a repeat whatever the model returns.
          avoidPicks,
          authorId: opts.authorId,
          homeTeamApiId: t.homeTeamApiId,
          awayTeamApiId: t.awayTeamApiId,
          fixtureApiId: t.fixtureApiId,
          ...(extra ? { quotaExperiment: "vip-quota-v1" } : {}),
        });
        const { predictions, sources } = extra ? await runExtraAttempt(t.fixtureApiId, config!, generate) : await generate();
        for (const s of [sources.homeTeam, sources.awayTeam, sources.standings, sources.h2h]) {
          if (s === "cache") base.cacheHits++;
          else if (s === "fetched") base.fetches++;
        }
        base.apiCallsSpent += sources.apiCalls;
        base.succeeded++;
        base.predictionsCreated += predictions.length;

        const written = await prisma.prediction.findMany({ where: { id: { in: predictions.map((p) => p.id) } }, select: { id: true, kickoff: true } });
        const mismatches = findKickoffMismatches(t.kickoff, written);
        if (mismatches.length) {
          base.kickoffMismatches.push(...mismatches);
          console.error(formatKickoffMismatches(label, mismatches));
        }
        base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: true, predictions: predictions.length });
      } catch (err: any) {
        if (isBatchPending(err)) { markDeferred(base, label, t.kickoff.toISOString()); continue; }
        const message = err?.message ?? String(err);
        await backOffVipPremiumFixture(t.fixtureApiId, now);
        base.failed++;
        base.results.push({ fixture: label, kickoff: t.kickoff.toISOString(), ok: false, error: message });
      }
    }

    base.quotaRemaining = (await getUsageSnapshot()).remaining;
    return { ...base, elapsedMs: Date.now() - startedAt, vipPremium };
  } finally {
    await releaseLock(holder);
  }
}
