/**
 * Paid metals — Platinum / Gold / Silver / Bronze inside VIP & Premium.
 *
 * Owner decision (24 Dec 2026): no limit on paid games (VIP and Premium may
 * carry far more than 7), categories inside the paid tiers, quality games
 * across all paid categories, no supply gates or starvation, paid tier gets
 * the best pipeline from ALL leagues (top, medium, small) and all favourable
 * markets, benchmark survivors are never thrown away, admin is alerted at
 * least a day ahead, quality / ROI / winnings over anything.
 *
 * THE HONEST READING. "No supply gates" removes ARTIFICIAL caps (daily
 * attempt quota as a supply ceiling, 15-row curation cap, 6/day review cap,
 * one-pick-per-fixture discard, league scope starvation, feed limit). It does
 * NOT remove the quality gate: a pick is only sold when model and market
 * independently agree (marketConfirmed.ts). Padding a feed with picks that
 * failed the benchmark would destroy the ROI this rebuild exists to protect.
 * Instead, every survivor is kept and labelled by metal, and near-survivors
 * are kept for a human (Bronze), never silently archived.
 *
 * BANDS (calibrated confidence + de-vigged market + gap + books + edge).
 * Edge = calibrated − market (pp). Fair odds = 100 / market.
 *   PLATINUM  Premium-exclusive. Gate-clearing, calibrated ≥80, market ≥80,
 *             gap ≤6, ≥8 books, edge ≥−2 (market not far stronger than the
 *             model). Scarce by design: prestige + the 80+ band is the only
 *             segment with measured positive ROI.
 *   GOLD      Gate-clearing, calibrated ≥78, market ≥78, gap ≤8.
 *   SILVER    Every other gate-clearing pick (calibrated ≥75, market 75–87,
 *             gap ≤10, ≥5 books). Unlimited.
 *   BRONZE    Did NOT clear the gate but survived the near-miss benchmark
 *             (calibrated ≥68, market ≥68, gap ≤15, ≥3 books) AND a human
 *             admin approved it. Never auto-published, always labelled, so
 *             subscribers can choose their risk with eyes open.
 * Market above 86.96% (fair odds <1.15) earns no metal: too short to sell.
 *
 * STORAGE. No schema migration: the metal is frozen into the existing
 * marketConfirmation JSON at promotion/approval (metal, edgePP, fairOdds),
 * exactly like tier/entryPrice already are. Legacy rows derive a metal from
 * their frozen marketConfirmation where possible. An indexed column can be
 * added later if metal-filtered queries need it; nothing here requires it.
 *
 * ROLLBACK. PAID_METALS=off restores pre-metal behaviour (caps, scope,
 * one-per-fixture discard, tier sections) with no deploy. Band thresholds
 * are env-tunable (PAID_METAL_*).
 */

export type PaidMetal = "PLATINUM" | "GOLD" | "SILVER" | "BRONZE";
export const PAID_METALS: readonly PaidMetal[] = ["PLATINUM", "GOLD", "SILVER", "BRONZE"];
export const METAL_LABEL: Record<PaidMetal, string> = {
  PLATINUM: "Platinum",
  GOLD: "Gold",
  SILVER: "Silver",
  BRONZE: "Bronze",
};
/** Metals a VIP member sees. Platinum is the Premium exclusive. */
export const VIP_METALS: readonly PaidMetal[] = ["GOLD", "SILVER", "BRONZE"];
export const PREMIUM_METALS: readonly PaidMetal[] = PAID_METALS;

export function paidMetalsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.PAID_METALS ?? "").trim().toLowerCase() !== "off";
}

export type MetalConfig = {
  platinumMinCalibrated: number;
  platinumMinMarket: number;
  platinumMaxGapPP: number;
  platinumMinBookmakers: number;
  platinumMinEdgePP: number;
  goldMinCalibrated: number;
  goldMinMarket: number;
  goldMaxGapPP: number;
  bronzeMinCalibrated: number;
  bronzeMinMarket: number;
  bronzeMaxGapPP: number;
  bronzeMinBookmakers: number;
  /** Max promoted picks per fixture (different market families). 0 = no cap. */
  maxPerFixture: number;
};

const num = (env: Record<string, string | undefined>, key: string, fallback: number, lo: number, hi: number) => {
  const v = Number(env[key]);
  return Number.isFinite(v) && env[key]?.trim() ? Math.min(hi, Math.max(lo, v)) : fallback;
};

export function metalConfig(env: Record<string, string | undefined> = process.env): MetalConfig {
  return {
    platinumMinCalibrated: num(env, "PAID_METAL_PLATINUM_MIN_CONFIDENCE", 80, 75, 95),
    platinumMinMarket: num(env, "PAID_METAL_PLATINUM_MIN_MARKET", 80, 75, 95),
    platinumMaxGapPP: num(env, "PAID_METAL_PLATINUM_MAX_GAP_PP", 6, 0, 20),
    platinumMinBookmakers: num(env, "PAID_METAL_PLATINUM_MIN_BOOKMAKERS", 8, 1, 30),
    platinumMinEdgePP: num(env, "PAID_METAL_PLATINUM_MIN_EDGE_PP", -2, -20, 20),
    goldMinCalibrated: num(env, "PAID_METAL_GOLD_MIN_CONFIDENCE", 78, 75, 95),
    goldMinMarket: num(env, "PAID_METAL_GOLD_MIN_MARKET", 78, 75, 95),
    goldMaxGapPP: num(env, "PAID_METAL_GOLD_MAX_GAP_PP", 8, 0, 20),
    bronzeMinCalibrated: num(env, "PAID_METAL_BRONZE_MIN_CONFIDENCE", 68, 50, 90),
    bronzeMinMarket: num(env, "PAID_METAL_BRONZE_MIN_MARKET", 68, 50, 95),
    bronzeMaxGapPP: num(env, "PAID_METAL_BRONZE_MAX_GAP_PP", 15, 0, 40),
    bronzeMinBookmakers: num(env, "PAID_METAL_BRONZE_MIN_BOOKMAKERS", 3, 1, 20),
    maxPerFixture: num(env, "PAID_METAL_MAX_PER_FIXTURE", 2, 0, 10),
  };
}

export type MetalInput = {
  /** Calibrated model confidence 0–100 (provider-calibrated, not raw). */
  calibratedConfidence: number;
  /** De-vigged market probability 0–100, or null when unpriced. */
  marketProbability: number | null;
  gapPP: number | null;
  bookmakers: number | null;
  /** Cleared the real market-confirmation gate (75/75, gap ≤10, ≥5 books, fresh). */
  gateConfirmed: boolean;
  /** A human admin approved this near-miss for the paid feed. Bronze only. */
  adminApproved?: boolean;
  /** Recorded entry odds when known; used only for display/ROI, never to inflate a band. */
  entryOdds?: number | null;
};

export type MetalAssessment = {
  metal: PaidMetal;
  /** calibrated − market, pp. Positive = model sees more than the market. */
  edgePP: number;
  fairOdds: number;
  /** Ranking score inside a metal: weaker-side strength, then edge, then books. */
  score: number;
  reasons: string[];
};

const MAX_MARKET = 100 / 1.15; // fair odds ≥1.15 or too short to sell

export function assessMetal(input: MetalInput, cfg: MetalConfig = metalConfig()): MetalAssessment | null {
  const { calibratedConfidence: cal, marketProbability: mkt, bookmakers: books } = input;
  if (mkt == null || books == null || !Number.isFinite(cal)) return null;
  if (mkt > MAX_MARKET) return null; // too short: no metal at any band
  const gap = input.gapPP ?? Math.abs(cal - mkt);
  const edgePP = cal - mkt;
  const fairOdds = 100 / mkt;
  const score = Math.min(cal, mkt) * 2 + edgePP + Math.min(books, 12) - gap;
  const base = { edgePP, fairOdds, score };

  if (!input.gateConfirmed) {
    // Bronze is the only non-gate metal, and only with a human decision.
    if (!input.adminApproved) return null;
    if (cal < cfg.bronzeMinCalibrated || mkt < cfg.bronzeMinMarket || gap > cfg.bronzeMaxGapPP || books < cfg.bronzeMinBookmakers) return null;
    return { ...base, metal: "BRONZE", reasons: [`admin-approved near-miss: calibrated ${cal.toFixed(0)}, market ${mkt.toFixed(0)}%, gap ${gap.toFixed(0)}pp, ${books} books`] };
  }
  if (cal >= cfg.platinumMinCalibrated && mkt >= cfg.platinumMinMarket && gap <= cfg.platinumMaxGapPP
    && books >= cfg.platinumMinBookmakers && edgePP >= cfg.platinumMinEdgePP) {
    return { ...base, metal: "PLATINUM", reasons: [`calibrated ${cal.toFixed(0)} ≥${cfg.platinumMinCalibrated}, market ${mkt.toFixed(0)}% ≥${cfg.platinumMinMarket}%, gap ${gap.toFixed(0)}pp, ${books} books, edge ${edgePP >= 0 ? "+" : ""}${edgePP.toFixed(1)}pp`] };
  }
  if (cal >= cfg.goldMinCalibrated && mkt >= cfg.goldMinMarket && gap <= cfg.goldMaxGapPP) {
    return { ...base, metal: "GOLD", reasons: [`calibrated ${cal.toFixed(0)} ≥${cfg.goldMinCalibrated}, market ${mkt.toFixed(0)}% ≥${cfg.goldMinMarket}%, gap ${gap.toFixed(0)}pp`] };
  }
  return { ...base, metal: "SILVER", reasons: [`gate-clearing: calibrated ${cal.toFixed(0)}, market ${mkt.toFixed(0)}%, gap ${gap.toFixed(0)}pp, ${books} books`] };
}

/**
 * Category tags for a metal. Platinum is Premium-only (the exclusive);
 * Gold/Silver/Bronze carry both tags so Premium (which includes VIP access)
 * and VIP both see them, sectioned by metal on dashboard/email.
 */
export function categoriesForMetal(metal: PaidMetal): string[] {
  return metal === "PLATINUM" ? ["PREMIUM"] : ["VIP", "PREMIUM"];
}

/** Market families: picks inside one family are correlated views of one outcome. */
export function marketFamily(marketType: string): string {
  if (marketType === "MATCH_WINNER" || marketType === "DOUBLE_CHANCE" || marketType === "DRAW_NO_BET") return "RESULT";
  if (marketType === "OVER_UNDER" || marketType === "TEAM_TOTAL") return "GOALS";
  if (marketType === "BTTS") return "BTTS";
  return marketType;
}

/**
 * Which gate-passing selections on one fixture promote, and which are
 * retained for review. Unlimited across fixtures; per fixture at most
 * maxPerFixture (default 2) and never two from one market family — a win
 * pick and its double-chance twin are one opinion sold twice. Everything
 * not promoted is RETAINED (review), never discarded: it survived the
 * benchmark. Pure.
 */
export function selectFixtureSurvivors<T extends { id: string; marketType: string; score: number }>(
  passing: readonly T[],
  cfg: MetalConfig = metalConfig(),
): { promote: T[]; retain: T[] } {
  const ranked = [...passing].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const promote: T[] = [];
  const retain: T[] = [];
  const families = new Set<string>();
  for (const item of ranked) {
    const fam = marketFamily(item.marketType);
    if ((cfg.maxPerFixture === 0 || promote.length < cfg.maxPerFixture) && !families.has(fam)) {
      promote.push(item);
      families.add(fam);
    } else {
      retain.push(item);
    }
  }
  return { promote, retain };
}

/** Read a frozen metal off marketConfirmation JSON; derive for legacy rows when possible. */
export function metalOf(row: {
  marketConfirmation?: unknown;
  confidence?: number | null;
  provenance?: string | null;
}): PaidMetal | null {
  const mc = row.marketConfirmation as {
    metal?: unknown; calibratedConfidence?: unknown; modelProbability?: unknown;
    marketProbability?: unknown; gapPP?: unknown; bookmakers?: unknown; nearMiss?: unknown;
  } | null;
  if (mc && typeof mc.metal === "string" && (PAID_METALS as readonly string[]).includes(mc.metal)) {
    return mc.metal as PaidMetal;
  }
  if (!mc || typeof mc.marketProbability !== "number") return null;
  const cal = typeof mc.calibratedConfidence === "number" ? mc.calibratedConfidence
    : typeof mc.modelProbability === "number" ? mc.modelProbability
    : typeof row.confidence === "number" ? row.confidence : null;
  if (cal == null) return null;
  const assessed = assessMetal({
    calibratedConfidence: cal,
    marketProbability: mc.marketProbability,
    gapPP: typeof mc.gapPP === "number" ? mc.gapPP : null,
    bookmakers: typeof mc.bookmakers === "number" ? mc.bookmakers : 5,
    gateConfirmed: mc.nearMiss !== true,
    adminApproved: mc.nearMiss === true,
  });
  return assessed?.metal ?? null;
}

/** Group rows into metal sections in prestige order; unmetalled rows last under Silver rules are caller's choice. */
export function groupByMetal<T>(rows: readonly T[], metal: (row: T) => PaidMetal | null): Array<{ metal: PaidMetal; rows: T[] }> {
  return PAID_METALS
    .map((m) => ({ metal: m, rows: rows.filter((r) => metal(r) === m) }))
    .filter((s) => s.rows.length > 0);
}
