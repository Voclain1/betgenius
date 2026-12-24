/**
 * Paid near-miss review queue — pure rules, no database, no network.
 *
 * WHY. The paid gate is deliberately strict (calibrated 75/80, market
 * 75–87%, gap ≤10pp, 5+ books, fresh quote), so on a thin slate VIP/Premium
 * can sit empty even when strong high-probability markets exist just under
 * the bar. Owner decision (21 Dec 2026): the system should still surface
 * those best near-misses — but ONLY to an admin review queue, clearly
 * separate from other picks, never auto-published to a paid feed. The bar
 * does not move; a human decides whether a near-miss earns a paid slot.
 *
 * Bands (env-tunable, defaults): VIP-review calibrated ≥70, market ≥70;
 * Premium-review calibrated ≥75, market ≥75; gap ≤15pp; ≥3 bookmakers;
 * quote ≤2h old (same freshness as the gate). A candidate that already
 * clears the real gate is NOT a near-miss — it belongs to normal promotion.
 * Cap 6 queued per kickoff day. Trigger: a kickoff day in the 72h window
 * with fewer than 4 published VIP or 2 published Premium picks.
 *
 * ROLLBACK. PAID_REVIEW_QUEUE=off stops queueing with no deploy. Queued rows
 * stay in review for an admin either way; nothing here publishes.
 */
/** Same sellable markets the paid gate evaluates (marketConfirmed.ts). */
export const NEAR_MISS_ELIGIBLE_MARKET_TYPES = ["MATCH_WINNER", "DOUBLE_CHANCE", "OVER_UNDER", "BTTS", "DRAW_NO_BET"] as const;

export type PaidReviewTier = "VIP" | "PREMIUM";

export type NearMissConfig = {
  enabled: boolean;
  vipTarget: number;
  premiumTarget: number;
  capPerDay: number;
  vipMinCalibrated: number;
  vipMinMarket: number;
  premiumMinCalibrated: number;
  premiumMinMarket: number;
  maxGapPP: number;
  minBookmakers: number;
  maxQuoteAgeMs: number;
};

const num = (env: Record<string, string | undefined>, key: string, fallback: number, lo: number, hi: number) => {
  const v = Number(env[key]);
  return Number.isFinite(v) && env[key]?.trim() ? Math.min(hi, Math.max(lo, v)) : fallback;
};

export function nearMissConfig(env: Record<string, string | undefined> = process.env): NearMissConfig {
  return {
    enabled: (env.PAID_REVIEW_QUEUE ?? "").trim().toLowerCase() !== "off",
    vipTarget: num(env, "PAID_REVIEW_VIP_TARGET", 4, 0, 20),
    premiumTarget: num(env, "PAID_REVIEW_PREMIUM_TARGET", 2, 0, 20),
    // Metals: no cap (0 = unlimited) — survivors are retained, not rationed.
    capPerDay: num(env, "PAID_REVIEW_CAP_PER_DAY", (env.PAID_METALS ?? "").trim().toLowerCase() !== "off" ? 0 : 6, 0, 500),
    vipMinCalibrated: num(env, "PAID_REVIEW_VIP_MIN_CONFIDENCE", 70, 50, 90),
    vipMinMarket: num(env, "PAID_REVIEW_VIP_MIN_MARKET", 70, 50, 95),
    premiumMinCalibrated: num(env, "PAID_REVIEW_PREMIUM_MIN_CONFIDENCE", 75, 50, 95),
    premiumMinMarket: num(env, "PAID_REVIEW_PREMIUM_MIN_MARKET", 75, 50, 95),
    maxGapPP: num(env, "PAID_REVIEW_MAX_GAP_PP", 15, 0, 40),
    minBookmakers: num(env, "PAID_REVIEW_MIN_BOOKMAKERS", 3, 1, 20),
    maxQuoteAgeMs: num(env, "PAID_REVIEW_MAX_QUOTE_AGE_HOURS", 2, 0.25, 24) * 3_600_000,
  };
}

export type NearMissCandidate = {
  id: string;
  fixtureKey: string;
  marketType: string;
  selectionKey: string;
  kickoffDay: string;
  calibratedConfidence: number;
  marketProbability: number | null;
  gapPP: number | null;
  bookmakers: number | null;
  quoteAgeMs: number | null;
  /** Already clears the real paid gate: normal promotion owns it, not review. */
  gateConfirmed: boolean;
  /** Repeats a published/free pick on the fixture: never queue. */
  repeatsExisting: boolean;
};

export type NearMissReason = { code: string; detail: string };
export type NearMissAssessment = {
  tier: PaidReviewTier;
  score: number;
  reasons: NearMissReason[];
};

/** Which real-gate bars this candidate missed, and by how much. */
export function nearMissReasons(c: NearMissCandidate, tier: PaidReviewTier): NearMissReason[] {
  const confFloor = tier === "PREMIUM" ? 80 : 75;
  const marketFloor = tier === "PREMIUM" ? 80 : 75;
  const reasons: NearMissReason[] = [];
  if (c.calibratedConfidence < confFloor)
    reasons.push({ code: "CONFIDENCE_BELOW_FLOOR", detail: `calibrated ${c.calibratedConfidence.toFixed(0)} vs ${tier} floor ${confFloor} (−${(confFloor - c.calibratedConfidence).toFixed(0)})` });
  if (c.marketProbability != null && c.marketProbability < marketFloor)
    reasons.push({ code: "MARKET_BELOW_FLOOR", detail: `market ${c.marketProbability.toFixed(0)}% vs ${tier} floor ${marketFloor}% (−${(marketFloor - c.marketProbability).toFixed(0)})` });
  if (c.marketProbability != null && c.marketProbability > 86.96)
    reasons.push({ code: "MARKET_TOO_SHORT", detail: `market ${c.marketProbability.toFixed(0)}% above 87% cap (price too short)` });
  if (c.gapPP != null && c.gapPP > 10)
    reasons.push({ code: "GAP_TOO_WIDE", detail: `model–market gap ${c.gapPP.toFixed(0)}pp vs 10pp max` });
  if (c.bookmakers != null && c.bookmakers < 5)
    reasons.push({ code: "THIN_COVERAGE", detail: `${c.bookmakers} bookmakers vs 5 minimum` });
  if (!reasons.length) reasons.push({ code: "NEAR_MISS", detail: "just under the paid gate" });
  return reasons;
}

export function assessNearMiss(c: NearMissCandidate, cfg: NearMissConfig): NearMissAssessment | null {
  if (!cfg.enabled || c.gateConfirmed || c.repeatsExisting) return null;
  if (!(NEAR_MISS_ELIGIBLE_MARKET_TYPES as readonly string[]).includes(c.marketType)) return null;
  if (c.marketProbability == null || c.gapPP == null || c.bookmakers == null) return null;
  if (c.quoteAgeMs == null || c.quoteAgeMs > cfg.maxQuoteAgeMs) return null;
  if (c.gapPP > cfg.maxGapPP || c.bookmakers < cfg.minBookmakers) return null;
  const tier: PaidReviewTier | null =
    c.calibratedConfidence >= cfg.premiumMinCalibrated && c.marketProbability >= cfg.premiumMinMarket ? "PREMIUM"
    : c.calibratedConfidence >= cfg.vipMinCalibrated && c.marketProbability >= cfg.vipMinMarket ? "VIP"
    : null;
  if (!tier) return null;
  const score = c.calibratedConfidence + c.marketProbability - c.gapPP * 1.5 + Math.min(c.bookmakers, 10);
  return { tier, score, reasons: nearMissReasons(c, tier) };
}

/** A kickoff day needs the review queue when either tier is under target. */
export function supplyBelowTarget(vip: number, premium: number, cfg: NearMissConfig): boolean {
  return cfg.enabled && (vip < cfg.vipTarget || premium < cfg.premiumTarget);
}

export type SelectedNearMiss<T extends NearMissCandidate> = { candidate: T; assessment: NearMissAssessment };

/**
 * Rank, dedupe (one per fixture+market+selection, best score wins; one per
 * fixture overall so review is not flooded with the same match), cap per
 * kickoff day. `alreadyQueuedKeys` are fixtureKeys already in PAID_REVIEW
 * or already carrying a published paid pick that day.
 */
export function selectNearMisses<T extends NearMissCandidate>(
  candidates: readonly T[],
  cfg: NearMissConfig,
  alreadyQueuedFixtureKeys: ReadonlySet<string> = new Set(),
): Array<SelectedNearMiss<T>> {
  const assessed = candidates
    .map((candidate) => ({ candidate, assessment: assessNearMiss(candidate, cfg) }))
    .filter((x): x is SelectedNearMiss<T> => x.assessment != null)
    .sort((a, b) => b.assessment.score - a.assessment.score || a.candidate.id.localeCompare(b.candidate.id));
  const seenFixture = new Set(alreadyQueuedFixtureKeys);
  const perDay = new Map<string, number>();
  const out: Array<SelectedNearMiss<T>> = [];
  for (const item of assessed) {
    if (seenFixture.has(item.candidate.fixtureKey)) continue;
    const dayCount = perDay.get(item.candidate.kickoffDay) ?? 0;
    if (cfg.capPerDay > 0 && dayCount >= cfg.capPerDay) continue; // 0 = unlimited (metals)
    seenFixture.add(item.candidate.fixtureKey);
    perDay.set(item.candidate.kickoffDay, dayCount + 1);
    out.push(item);
  }
  return out;
}

/**
 * Severe thin-day review bands (24 Dec 2026: VIP 2 / Premium 0, queue 0).
 * When a day is severely under target, the REVIEW queue — human decides,
 * never auto-published — may look slightly wider and at slightly older
 * quotes (age is frozen into the review reasons). Defaults: VIP 68/68,
 * Premium 72/72, quote ≤6h; gap/books unchanged. Env-tunable;
 * PAID_REVIEW_THIN_DAY=off disables. The real paid gate never moves.
 */
export function severeThinDayConfig(cfg: NearMissConfig, env: Record<string, string | undefined> = process.env): NearMissConfig {
  if ((env.PAID_REVIEW_THIN_DAY ?? "").trim().toLowerCase() === "off") return cfg;
  return {
    ...cfg,
    vipMinCalibrated: Math.min(cfg.vipMinCalibrated, num(env, "PAID_REVIEW_THIN_VIP_MIN_CONFIDENCE", 68, 50, 90)),
    vipMinMarket: Math.min(cfg.vipMinMarket, num(env, "PAID_REVIEW_THIN_VIP_MIN_MARKET", 68, 50, 95)),
    premiumMinCalibrated: Math.min(cfg.premiumMinCalibrated, num(env, "PAID_REVIEW_THIN_PREMIUM_MIN_CONFIDENCE", 72, 50, 95)),
    premiumMinMarket: Math.min(cfg.premiumMinMarket, num(env, "PAID_REVIEW_THIN_PREMIUM_MIN_MARKET", 72, 50, 95)),
    maxQuoteAgeMs: Math.max(cfg.maxQuoteAgeMs, num(env, "PAID_REVIEW_THIN_MAX_QUOTE_AGE_HOURS", 6, 0.25, 24) * 3_600_000),
  };
}

/** Severe = a day with no Premium at all or under half the VIP target. */
export function severeSupplyDay(vip: number, premium: number, cfg: NearMissConfig): boolean {
  return cfg.enabled && (premium === 0 || vip < Math.ceil(cfg.vipTarget / 2));
}
