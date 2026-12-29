/**
 * Paid near-miss review queue — database side. Rules live in
 * src/lib/paidNearMiss.ts (pure); this module reads candidates, stamps the
 * selected rows PAID_REVIEW with their tier categories, and freezes why
 * they missed the gate into marketConfirmation for the reviewer.
 *
 * Sources: every PENDING_REVIEW draft in the 72h window on an eligible
 * market — dedicated-pass rejects/held drafts and ordinary drafts alike —
 * priced against the cached quote. No model calls, no odds fetching: this
 * runs after normal promotion inside applyVipPremiumGate and must stay
 * cheap. A row queued here is never auto-published (the auto-publish loop
 * only takes VIP_GENERATED/PREMIUM_GENERATED) and the gate excludes
 * PAID_REVIEW from re-entry, so the hold is stable until an admin decides.
 */
import { prisma } from "@/lib/prisma";
import { evaluateMarketConfirmed, devigProbability, drawNoBetProbability } from "@/lib/marketConfirmed";
import { toBookmakerSelection } from "@/lib/odds";
import type { MarketType } from "@/lib/markets";
import { paidFixtureKey } from "@/lib/geniusCuration";
import { lagosDateKey } from "@/lib/lagosDate";
import { PAID_REVIEW_PROVENANCE } from "@/lib/paidOnly";
import { setPredictionCategories } from "@/lib/predictions";
import { repeatsExistingPick, paidLookaheadHours } from "@/lib/vipPremiumOverlay";
import type { FixtureOdds } from "@/lib/odds";
import type { Selection } from "@/lib/markets";
import {
  nearMissConfig, selectNearMisses, supplyBelowTarget, severeThinDayConfig, severeSupplyDay,
  NEAR_MISS_ELIGIBLE_MARKET_TYPES, type NearMissCandidate,
} from "@/lib/paidNearMiss";

export type NearMissQueueResult = {
  queued: Array<{ predictionId: string; tier: "VIP" | "PREMIUM"; fixture: string; pick: string; reasons: string[] }>;
  daysBelowTarget: string[];
  candidates: number;
};

const categoriesForReviewTier = (tier: "VIP" | "PREMIUM") => (tier === "PREMIUM" ? ["VIP", "PREMIUM"] : ["VIP"]);

export async function collectPaidNearMisses(now: Date = new Date()): Promise<NearMissQueueResult> {
  const cfg = nearMissConfig();
  const empty: NearMissQueueResult = { queued: [], daysBelowTarget: [], candidates: 0 };
  if (!cfg.enabled) return empty; // capPerDay 0 = unlimited under metals

  const until = new Date(now.getTime() + paidLookaheadHours() * 3_600_000);
  const window = { kickoff: { gt: now, lte: until } };

  // Published paid supply per Lagos kickoff day in the window.
  const published = await prisma.prediction.findMany({
    where: { status: "PUBLISHED", ...window, categories: { some: { category: { in: ["VIP", "PREMIUM"] } } } },
    select: { kickoff: true, categories: { select: { category: true } } },
  });
  const supply = new Map<string, { vip: number; premium: number }>();
  for (const row of published) {
    if (!row.kickoff) continue;
    const day = lagosDateKey(row.kickoff);
    const s = supply.get(day) ?? { vip: 0, premium: 0 };
    if (row.categories.some((c) => c.category === "VIP")) s.vip++;
    if (row.categories.some((c) => c.category === "PREMIUM")) s.premium++;
    supply.set(day, s);
  }
  // Every day in the window counts, including days with zero published.
  const days: string[] = [];
  for (let t = now.getTime(); t <= until.getTime(); t += 12 * 3_600_000) {
    const d = lagosDateKey(new Date(t));
    if (!days.includes(d)) days.push(d);
  }
  // Metals: retain near-survivors every day, not only below-target days —
  // a Bronze candidate on a rich day is still tomorrow's supply and the
  // admin alert counts it. PAID_METALS=off restores below-target only.
  const metalsOn = (process.env.PAID_METALS ?? "").trim().toLowerCase() !== "off";
  const daysBelowTarget = metalsOn ? days : days.filter((d) => {
    const s = supply.get(d) ?? { vip: 0, premium: 0 };
    return supplyBelowTarget(s.vip, s.premium, cfg);
  });
  if (!daysBelowTarget.length) return empty;
  const below = new Set(daysBelowTarget);

  const drafts = await prisma.prediction.findMany({
    where: {
      status: "PENDING_REVIEW",
      ...window,
      marketType: { in: [...NEAR_MISS_ELIGIBLE_MARKET_TYPES] },
      provenance: { notIn: ["VIP_GENERATED", "PREMIUM_GENERATED", PAID_REVIEW_PROVENANCE] },
      aiJobId: { not: null },
    },
    select: {
      id: true, marketType: true, selection: true, confidence: true, market: true, pick: true,
      homeTeam: true, awayTeam: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, fixtureApiId: true,
      provenance: true, aiJob: { select: { model: true } },
    },
    take: 500,
  });
  const inScope = drafts.filter((d) => d.kickoff && below.has(lagosDateKey(d.kickoff)));
  if (!inScope.length) return { ...empty, daysBelowTarget };

  // Fixtures already queued or already carrying a published paid pick.
  const [alreadyQueued, publishedPaid] = await Promise.all([
    prisma.prediction.findMany({
      where: { provenance: PAID_REVIEW_PROVENANCE, status: "PENDING_REVIEW", ...window },
      select: { id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true },
    }),
    prisma.prediction.findMany({
      where: { status: "PUBLISHED", ...window, categories: { some: { category: { in: ["VIP", "PREMIUM"] } } } },
      select: { id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true },
    }),
  ]);
  const claimedFixtures = new Set((metalsOn ? alreadyQueued : [...alreadyQueued, ...publishedPaid]).map((r) => paidFixtureKey(r)));

  // Published rows in window, for repeat exclusion (free picks included).
  const livePublished = await prisma.prediction.findMany({
    where: { status: "PUBLISHED", ...window },
    select: { id: true, fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, provenance: true, marketType: true, selection: true },
    take: 1000,
  });
  const publishedByFixture = new Map<string, typeof livePublished>();
  for (const r of livePublished) {
    const k = paidFixtureKey(r);
    publishedByFixture.set(k, [...(publishedByFixture.get(k) ?? []), r]);
  }

  const fixtureKeys = [...new Set(inScope.map((d) => paidFixtureKey(d)))];
  const cached = await prisma.fixtureOddsCache.findMany({
    where: { matchKey: { in: fixtureKeys } },
    select: { matchKey: true, oddsJson: true, fetchedAt: true },
  });
  const oddsByKey = new Map(cached.map((c) => [c.matchKey, c]));

  type Row = (typeof inScope)[number];
  const candidates: Array<NearMissCandidate & { row: Row }> = inScope.map((d) => {
    const key = paidFixtureKey(d);
    const entry = oddsByKey.get(key) ?? null;
    const verdict = evaluateMarketConfirmed({
      marketType: d.marketType,
      selection: d.selection as Selection,
      confidence: d.confidence,
      model: d.aiJob?.model ?? null,
      odds: (entry?.oddsJson as unknown as FixtureOdds | null) ?? null,
      fetchedAt: entry?.fetchedAt ?? null,
      now,
    });
    // The gate verdict returns early on MODEL_BELOW_FLOOR before reading the
    // market — exactly the near-miss population — so fill the market reading
    // directly from the cached quote when the verdict has none.
    let marketProbability = verdict.marketProbability;
    let bookmakers = verdict.bookmakers;
    const odds = (entry?.oddsJson as unknown as FixtureOdds | null) ?? null;
    if (marketProbability == null && odds) {
      const side = (d.selection as { value?: string } | null)?.value;
      const reading = d.marketType === "DRAW_NO_BET"
        ? (side === "HOME" || side === "AWAY" ? drawNoBetProbability(odds, side === "HOME" ? "Home" : "Away") : null)
        : (() => { const m = toBookmakerSelection(d.marketType as MarketType, d.selection as Selection); return m ? devigProbability(odds, m.market, m.value) : null; })();
      if (reading) { marketProbability = reading.probability; bookmakers = reading.bookmakers; }
    }
    const quoteAgeMs = verdict.quoteAgeMs ?? (entry?.fetchedAt ? now.getTime() - entry.fetchedAt.getTime() : null);
    return {
      id: d.id,
      row: d,
      fixtureKey: key,
      marketType: d.marketType,
      selectionKey: JSON.stringify(d.selection ?? null),
      kickoffDay: lagosDateKey(d.kickoff!),
      calibratedConfidence: verdict.calibratedConfidence,
      marketProbability,
      gapPP: marketProbability == null ? null : Math.abs(verdict.calibratedConfidence - marketProbability),
      bookmakers,
      quoteAgeMs,
      gateConfirmed: verdict.confirmed,
      repeatsExisting: repeatsExistingPick(d, publishedByFixture.get(key) ?? []),
    };
  });

  const severe = daysBelowTarget.some((d) => {
    const s = supply.get(d) ?? { vip: 0, premium: 0 };
    return severeSupplyDay(s.vip, s.premium, cfg);
  });
  const selected = selectNearMisses(candidates, severe ? severeThinDayConfig(cfg) : cfg, claimedFixtures);
  const queued: NearMissQueueResult["queued"] = [];
  for (const { candidate, assessment } of selected) {
    const entry = oddsByKey.get(candidate.fixtureKey) ?? null;
    // Stamp first (provenance drives paid-only category derivation), then tag
    // the tier categories manual so curation can never strip the hold.
    const stamped = await prisma.prediction.updateMany({
      where: { id: candidate.id, status: "PENDING_REVIEW", provenance: { not: PAID_REVIEW_PROVENANCE } },
      data: {
        provenance: PAID_REVIEW_PROVENANCE,
        marketConfirmation: {
          nearMiss: true,
          metal: "BRONZE",
          tier: assessment.tier,
          reasons: assessment.reasons,
          modelProbability: candidate.row.confidence,
          calibratedConfidence: candidate.calibratedConfidence,
          marketProbability: candidate.marketProbability,
          gapPP: candidate.gapPP,
          bookmakers: candidate.bookmakers,
          quoteFetchedAt: entry?.fetchedAt?.toISOString() ?? null,
          queuedAt: now.toISOString(),
        },
      },
    });
    if (stamped.count === 0) continue;
    const reviewCategories = categoriesForReviewTier(assessment.tier);
    await setPredictionCategories(candidate.id, reviewCategories, undefined, undefined, { manual: true, manualCategories: reviewCategories });
    queued.push({
      predictionId: candidate.id,
      tier: assessment.tier,
      fixture: `${candidate.row.homeTeam} v ${candidate.row.awayTeam}`,
      pick: candidate.row.pick,
      reasons: assessment.reasons.map((r) => r.detail),
    });
  }
  return { queued, daysBelowTarget, candidates: candidates.length };
}
