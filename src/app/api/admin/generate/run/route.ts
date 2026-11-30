import { NextResponse } from "next/server";
import { attributeApiJob } from "@/lib/football/usage";
import { paidPublicationOutcome } from "@/lib/vipPremiumReadiness";
import {
  JOB_GENERATE,
  JOB_GENERATE_BET_OF_DAY,
  JOB_GENERATE_EUROPEAN_CLUBS,
  JOB_GENERATE_GOALS,
  JOB_GENERATE_VIP_PREMIUM,
  recordRouteRun,
} from "@/lib/jobRuns";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { runEuropeanClubGeneration, runGeneration, runGoalsGeneration, runVipPremiumGeneration, runBankerPass, runComboPass } from "@/lib/generation/worker";
import { tooShortForPaid } from "@/lib/vipPremiumOverlay";
import { probeGoalsFixture } from "@/lib/goalsPipeline";
import {
  VIP_PREMIUM_DAILY_QUOTA,
  vipPremiumQuotaRemaining,
  applyVipPremiumGate,
  VIP_MARKET_FLOOR,
  PREMIUM_MARKET_FLOOR,
} from "@/lib/vipPremiumPipeline";
import {
  DOUBLES_DAILY_QUOTA,
  SAME_GAME_DOUBLE,
  doublesQuotaRemaining,
} from "@/lib/doublesTargeting";
import { comboDestinationCategories } from "@/lib/comboQuota";
import {
  selectBetOfTheDayTargets,
  betOfTheDayQuotaRemaining,
  BET_OF_DAY_DAILY_QUOTA,
  BET_OF_DAY_PRICE_BAND,
} from "@/lib/betOfTheDay";
import { z } from "zod";
import { curateBankerTips } from "@/lib/geniusCuration";

/**
 * Scheduled generation. Same shape and auth as /api/admin/settle and
 * /api/admin/refresh-enrichment — CRON_SECRET bearer for the external
 * scheduler, or an admin session for a manual run from the panel.
 *
 * Driven by cron-job.org rather than Vercel's own cron: this plan's crons are
 * capped at once per day, which is what commit 0d0e10c already worked around
 * for enrichment.
 */
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Free-tier categories only — VIP/PREMIUM stay a deliberate manual action, as in the bulk route. */
// SAME_GAME_DOUBLE is generation-targetable like the rest, but it is the only
// one whose job asks the model for SEVERAL markets rather than one — see
// marketBreadthForCategories. That is why it carries a quota of its own below.
const FREE_CATEGORIES = ["FEATURED", "GENIUS", "BANKER", "BET_OF_THE_DAY", "SAME_GAME_DOUBLE"] as const;

const Query = z.object({
  limit: z.coerce.number().min(1).max(25).default(12),
  categories: z.string().optional(),
  leagues: z.string().optional(),
});

async function isAuthorized(req: Request): Promise<boolean> {
  const auth = req.headers.get("authorization");
  if (process.env.CRON_SECRET && auth === `Bearer ${process.env.CRON_SECRET}`) return true;
  const session = await getServerSession(authOptions);
  return isAdmin(session?.user.role);
}

/**
 * The author recorded on scheduled runs.
 *
 * Predictions require an authorId, and a cron has no session. The oldest
 * SUPER_ADMIN/ADMIN is used so the row is attributable to a real account rather
 * than a synthetic one that would need its own user record and access rules.
 */
async function resolveAuthorId(sessionUserId?: string): Promise<string | null> {
  if (sessionUserId) return sessionUserId;
  const admin = await prisma.user.findFirst({
    where: { role: { in: ["SUPER_ADMIN", "ADMIN"] } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  return admin?.id ?? null;
}

async function handleGenerationRequest(req: Request): Promise<NextResponse> {
  if (!(await isAuthorized(req))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const url = new URL(req.url);
  const parsed = Query.safeParse(Object.fromEntries(url.searchParams));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const { limit, categories, leagues } = parsed.data;

  const session = await getServerSession(authOptions);
  const authorId = await resolveAuthorId(session?.user.id);
  if (!authorId) return NextResponse.json({ error: "No admin user to attribute generated predictions to" }, { status: 500 });

  // The dedicated Goals pass takes no categories or leagues: its targets are
  // fixtures ordinary generation has already covered, chosen by
  // selectGoalsTargets. It never reaches runGeneration's ledger path.
  if (url.searchParams.get("goals") === "1") {
    // ?dryRun=1 — the same switch curate-accumulators uses. Calls the live
    // model and reports what the gates would do, writing nothing at all; see
    // probeGoalsFixture. ?fixtureApiId= probes one specific covered fixture.
    if (url.searchParams.get("dryRun") === "1") {
      const fixtureApiId = Number(url.searchParams.get("fixtureApiId"));
      return NextResponse.json(await probeGoalsFixture({ fixtureApiId: Number.isInteger(fixtureApiId) && fixtureApiId > 0 ? fixtureApiId : null }), { status: 200 });
    }
    return NextResponse.json(await runGoalsGeneration({ authorId, limit }), { status: 200 });
  }

  /**
   * The European-club lane (src/lib/europeanClubs.ts). Like ?goals=1 it takes
   * no categories or leagues: its fixtures come from its own sweep, gated by
   * the market before anything is generated, and it never reaches the ledger
   * path. One fixture per run at most.
   */
  if (url.searchParams.get("european") === "1") {
    return NextResponse.json(await runEuropeanClubGeneration({ authorId }), { status: 200 });
  }

  /**
   * The dedicated VIP/PREMIUM pass.
   *
   * Requested with ?vipPremium=1 rather than a category, because its rows are
   * not VIP/PREMIUM picks until they pass the odds gate — tagging them up front
   * would put ungated picks straight into the paid feeds.
   *
   * An OVERLAY on fixtures ordinary generation has already covered (see
   * src/lib/vipPremiumOverlay.ts), so, like ?goals=1, it takes no categories or
   * leagues and never reaches runGeneration's ledger path. It no longer has to
   * run before ordinary generation: its pool is the same whenever it fires.
   */
  if (url.searchParams.get("vipPremium") === "1") {
    const remaining = await vipPremiumQuotaRemaining();
    if (remaining <= 0) {
      return NextResponse.json({
        ok: true,
        skipped: "daily VIP/PREMIUM generation quota already spent",
        quota: VIP_PREMIUM_DAILY_QUOTA,
        generatedToday: VIP_PREMIUM_DAILY_QUOTA,
        claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
      });
    }
    const report = await runVipPremiumGeneration({ authorId, limit: Math.min(remaining, limit) });
    // The gate runs in the SAME request, immediately after generation, so a
    // passing pick is promoted before anything else can look at the feeds and
    // while the odds quote is still inside its two-hour freshness window.
    // A promoted pick that clears the full publish-time gate is published here,
    // through the shared review transition, attributed to the run's author.
    const gate = await applyVipPremiumGate({ actorId: authorId });
    const describe = (p: (typeof gate.promotedVip)[number]) => ({
      fixture: p.fixture, pick: p.pick, tier: p.tier,
      model: p.verdict.modelProbability,
      market: p.verdict.marketProbability,
      gapPP: p.verdict.gapPP,
      bookmakers: p.verdict.bookmakers,
    });
    return NextResponse.json({
      ...report,
      vipPremium: {
        quota: VIP_PREMIUM_DAILY_QUOTA,
        remainingBeforeRun: remaining,
        vipMarketFloor: VIP_MARKET_FLOOR,
        premiumMarketFloor: PREMIUM_MARKET_FLOOR,
        ...report.vipPremium,
        evaluated: gate.evaluated,
        fixtures: gate.fixtures,
        promotedVip: gate.promotedVip.map(describe),
        promotedPremium: gate.promotedPremium.map(describe),
        rejectedReasons: gate.rejected.reduce<Record<string, number>>((acc, r) => {
          const k = r.verdict.reason ?? (tooShortForPaid(r.verdict.marketProbability) ? "TOO_SHORT_TO_SELL" : "BELOW_TIER_FLOOR");
          acc[k] = (acc[k] ?? 0) + 1;
          return acc;
        }, {}),
        runnersUp: gate.runnersUp.length,
        duplicateFixture: gate.duplicateFixture.length,
        repeatsExistingPick: gate.repeatsExisting.length,
        archivedDrafts: gate.archived,
        heldForAdmin: gate.heldForAdmin.map(describe),
        heldForRequote: gate.heldForRequote,
        published: gate.published.length,
        publicationOutcome: paidPublicationOutcome({
          evaluated: gate.evaluated, promoted: gate.promotedVip.length + gate.promotedPremium.length,
          published: gate.published.length, publishHeld: gate.publishHeld.length,
          heldForRequote: gate.heldForRequote, generationFailed: report.failed,
        }),
        publishHeld: gate.publishHeld,
        ordinaryPaidTagsRemoved: gate.ordinaryPaidTagsRemoved,
      },
    }, { status: 200 });
  }

  const requested = categories?.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean) ?? [];
  const valid = requested.filter((c): c is (typeof FREE_CATEGORIES)[number] => FREE_CATEGORIES.includes(c as any));
  const leagueApiIds = leagues?.split(",").map((l) => Number(l.trim())).filter((n) => Number.isFinite(n));

  /**
   * Bet of the Day generation is PRICE-FIRST and quota-capped, so it does not
   * take the ordinary "next N candidates" path.
   *
   * Rather than generating bolder picks broadly and discarding those whose
   * price misses the 2.20-4.50 band — ~11 api-football calls plus a model call
   * per discard — only fixtures the market has ALREADY priced into the band are
   * handed to the worker, via its matchKeys allow-list. Same worker, same lock,
   * same ledger; only the candidate set differs.
   */
  const wantsBetOfTheDay = valid.includes("BET_OF_THE_DAY");
  /**
   * BANKER is no longer generated. ?categories=BANKER (the existing scheduled
   * call) now runs Banker curation: the day's highest-confidence published
   * picks from any feed. The old pass could only target fixtures ordinary
   * generation had not claimed, so it only ever saw the leftovers. See
   * BANKER_MAX_PICKS in src/lib/geniusCuration.ts.
   */
  if (valid.includes("BANKER")) {
    return NextResponse.json({ ok: true, banker: await curateBankerTips() }, { status: 200 });
  }
  let matchKeys: string[] | undefined;
  let targeting: Record<string, unknown> | undefined;

  if (wantsBetOfTheDay) {
    const remaining = await betOfTheDayQuotaRemaining();
    if (remaining <= 0) {
      return NextResponse.json({
        ok: true,
        skipped: "daily Bet of the Day generation quota already spent",
        quota: BET_OF_DAY_DAILY_QUOTA,
        generatedToday: BET_OF_DAY_DAILY_QUOTA,
        claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
      });
    }
    const selection = await selectBetOfTheDayTargets(new Date(), Math.min(remaining, limit));
    matchKeys = selection.targets.map((t) => t.matchKey);
    targeting = {
      quota: BET_OF_DAY_DAILY_QUOTA,
      remainingBeforeRun: remaining,
      candidatesConsidered: selection.considered,
      pricedInBand: selection.pricedInBand,
      priceBand: BET_OF_DAY_PRICE_BAND,
      targets: selection.targets.map((t) => ({
        match: `${t.homeTeam} v ${t.awayTeam}`,
        kickoff: t.kickoff.toISOString(),
        market: t.market,
        selection: t.selection,
        price: t.price,
        bookmakers: t.bookmakers,
      })),
    };
  }

  /** Legacy explicit doubles requests share the same measured daily cap as the
   * regular combo mix. The source legs are isolated during persistence and the
   * assembled output is tagged SAME_GAME_DOUBLE plus any other category the
   * request named. There is no FEATURED fallback (see comboQuota.ts).
   */
  const wantsDoubles = valid.includes("SAME_GAME_DOUBLE");
  let doublesTargeting: Record<string, unknown> | undefined;
  let effectiveLimit = limit;

  if (wantsDoubles) {
    const remaining = await doublesQuotaRemaining();
    if (remaining <= 0) {
      return NextResponse.json({
        ok: true,
        skipped: "daily same-game double generation quota already spent",
        quota: DOUBLES_DAILY_QUOTA,
        generatedToday: DOUBLES_DAILY_QUOTA,
        claimed: 0, succeeded: 0, failed: 0, abandoned: 0, predictionsCreated: 0,
      });
    }
    effectiveLimit = Math.min(remaining, limit);
    doublesTargeting = { quota: DOUBLES_DAILY_QUOTA, remainingBeforeRun: remaining, limitApplied: effectiveLimit };
  }

  /**
   * For the fixtures ordinary scheduled generation takes as combos (see the
   * adaptive rule below), it produces an internally isolated set of legs and
   * one compatible compound pick. The legs remain available for independent
   * settlement without appearing as duplicate loose picks in FEATURED/TODAY.
   * Every other fixture takes the single-market path.
   */
  // The combo share is decided per fixture by the worker, from that fixture's
  // own kickoff day (adaptiveComboTarget in src/lib/comboQuota.ts), rather than
  // by putting the whole run into REGULAR_COMBO while the daily quota has room.
  // That older rule spent the first 20 jobs of every Lagos day on combos, which
  // on a quiet slate was nearly the whole queue. DOUBLES_DAILY_QUOTA remains as
  // the per-creation-day spend ceiling.
  //
  // Doubles are tagged SAME_GAME_DOUBLE plus only the categories this request
  // named explicitly. The ["FEATURED"] default below is generation
  // calibration, not a destination: an ordinary double is no longer put in
  // FEATURED by default.
  const wantsRegularCombo = !wantsBetOfTheDay && !wantsDoubles;
  let regularComboTargeting: Record<string, unknown> | undefined;
  let adaptiveCombo: { dailyRemaining: number; comboCategories: string[] } | undefined;
  if (wantsRegularCombo) {
    const remaining = await doublesQuotaRemaining();
    adaptiveCombo = { dailyRemaining: remaining, comboCategories: valid.filter((c) => c !== SAME_GAME_DOUBLE) };
    regularComboTargeting = {
      spendCeiling: DOUBLES_DAILY_QUOTA,
      remainingBeforeRun: remaining,
      destinationCategories: comboDestinationCategories(adaptiveCombo.comboCategories),
    };
  }

  const report = await runGeneration({
    authorId,
    categories: valid.length ? valid : ["FEATURED"],
    leagueApiIds: leagueApiIds?.length ? leagueApiIds : undefined,
    matchKeys,
    limit: effectiveLimit,
    adaptiveCombo,
  });
  if (regularComboTargeting && report.comboPlan) regularComboTargeting.plan = report.comboPlan;

  // Nothing left for the ordinary pass (the early lane holds the slate): the
  // regular engine spends this slot on the Banker pass instead of idling
  // (src/lib/bankerPass.ts). Scheduled ordinary runs only, never a targeted one.
  // Also when the ordinary pass stood down only because the API budget is
  // nearly spent: the Banker pass then stands down itself, but the combo pass
  // works from cached data and needs no API call. Never while another run
  // holds the generation lease.
  const budgetStandDown = !report.ok && /budget nearly exhausted/.test(report.reason ?? "");
  if (wantsRegularCombo && !matchKeys && !leagueApiIds?.length && (report.ok || budgetStandDown) && report.claimed === 0) {
    const banker = await runBankerPass({ authorId });
    Object.assign(report, { bankerPass: { ...banker.bankerPass, ok: banker.ok, reason: banker.reason, claimed: banker.claimed, apiCallsSpent: banker.apiCallsSpent } });
    // Still nothing to do: a combo for an early-covered fixture (src/lib/comboPass.ts).
    if (banker.claimed === 0 && !/already in progress/.test(banker.reason ?? "")) {
      const combo = await runComboPass({ authorId });
      Object.assign(report, { comboPass: { ...combo.comboPass, ok: combo.ok, reason: combo.reason, claimed: combo.claimed, apiCallsSpent: combo.apiCallsSpent } });
    }
  }

  if (targeting) return NextResponse.json({ ...report, betOfTheDay: targeting }, { status: 200 });
  if (doublesTargeting) return NextResponse.json({ ...report, sameGameDoubles: doublesTargeting }, { status: 200 });
  if (regularComboTargeting) return NextResponse.json({ ...report, regularCombo: regularComboTargeting }, { status: 200 });

  // A run that found the lock held is a normal outcome, not a failure — the
  // external scheduler must not treat overlapping pokes as errors and start
  // alerting or backing off.
  return NextResponse.json(report, { status: 200 });
}

/**
 * The scheduled entry point. Delegates to the handler unchanged and records
 * the run, so a starving pass is diagnosable from /admin/jobs instead of from
 * cron-job.org.
 *
 * The job NAME is derived from the query, because one endpoint serves three
 * different scheduled passes and lumping them into one history would hide
 * exactly the comparison that matters: ordinary generation firing 96 times a day
 * while the paid pass fires 4 times in a fortnight.
 */
async function getUnattributed(req: Request) {
  const url = new URL(req.url);
  const categories = (url.searchParams.get("categories") ?? "").toUpperCase();
  const job =
    url.searchParams.get("vipPremium") === "1"
      ? JOB_GENERATE_VIP_PREMIUM
      : url.searchParams.get("goals") === "1"
        ? JOB_GENERATE_GOALS
      : url.searchParams.get("european") === "1"
        ? JOB_GENERATE_EUROPEAN_CLUBS
      : categories.includes("BET_OF_THE_DAY")
        ? JOB_GENERATE_BET_OF_DAY
        : JOB_GENERATE;

  // A dry run is not an execution: recording it would put a run in the
  // generate-goals history that generated nothing (same rule as
  // curateAccumulators' dryRun).
  if (url.searchParams.get("goals") === "1" && url.searchParams.get("dryRun") === "1") return handleGenerationRequest(req);

  const startedAt = Date.now();
  const response = await handleGenerationRequest(req);
  await recordRouteRun(job, response, startedAt, (p) =>
    p?.skipped
      ? `stood down: ${p.skipped}`
      : `claimed ${p?.claimed ?? 0}, succeeded ${p?.succeeded ?? 0}, failed ${p?.failed ?? 0}, predictions ${p?.predictionsCreated ?? 0}` +
        (p?.reservedForPaidTier ? `, reserved ${p.reservedForPaidTier} for paid tier` : "") +
        (p?.coverage ? `, scope ${p.coverage.mode} (${p.coverage.higherTierCount} higher-tier)` : "") +
        (p?.vipPremium ? `, paid overlay${p.vipPremium.widened ? ` (widened: ${p.vipPremium.coreFixtures ?? 0} core)` : ""}: ${p.vipPremium.considered} covered, ${p.vipPremium.inScope} eligible, ${p.vipPremium.oddsCalls ?? 0} odds calls, ${p.vipPremium.freshlyPriced} fresh, ${p.vipPremium.qualified} qualified, promoted VIP ${p.vipPremium.promotedVip?.length ?? 0} / PREMIUM ${p.vipPremium.promotedPremium?.length ?? 0}, published ${p.vipPremium.published ?? 0}, held ${p.vipPremium.publishHeld?.length ?? 0}${p.vipPremium.heldForAdmin?.length ? `, for admin review ${p.vipPremium.heldForAdmin.length}` : ""}` : "") +
        (p?.europeanClubs ? `, european clubs: ${p.europeanClubs.target ? `${p.europeanClubs.target.fixture} (${p.europeanClubs.target.club}), kept ${p.europeanClubs.judgement?.kept ? 1 : 0}, archived ${p.europeanClubs.judgement?.archived?.length ?? 0}` : `stood down: ${p.europeanClubs.stoodDown ?? "nothing to do"}`}` : "") +
        (p?.bankerPass ? (p.bankerPass.stoodDown ? `, banker pass stood down: ${p.bankerPass.stoodDown}` : `, banker pass: ${p.bankerPass.claimed ?? 0} assessed, published ${p.bankerPass.published ?? 0}, held ${p.bankerPass.held ?? 0}, archived ${p.bankerPass.archived ?? 0}`) : "") +
        (p?.comboPass ? (p.comboPass.stoodDown ? `, combo pass stood down: ${p.comboPass.stoodDown}` : `, combo pass: ${p.comboPass.combo ? "combo " + p.comboPass.combo.pick : "no compatible pair"}${p.comboPass.cacheOnly ? " (cached data)" : ""}`) : "") +
        (p?.goals ? (p.goals.stoodDown ? `, goals stood down: ${p.goals.stoodDown}` : `, goals: ${p.goals.considered} covered fixtures considered, published ${p.goals.published ?? 0}, held for review ${p.goals.heldForReview ?? 0}`) : ""),
  );
  return response;
}

// API-Football telemetry: requests made by this handler are attributed to this job (src/lib/football/usage.ts).
export const GET = attributeApiJob((req: Request) => { const q = new URL(req.url).searchParams; return q.get("vipPremium") === "1" ? "generate-vip-premium" : q.get("goals") === "1" ? "generate-goals" : q.get("european") === "1" ? "generate-european-clubs" : (q.get("categories") ?? "").toUpperCase().includes("BET_OF_THE_DAY") ? "generate-bet-of-the-day" : "generate-ordinary"; }, getUnattributed);
