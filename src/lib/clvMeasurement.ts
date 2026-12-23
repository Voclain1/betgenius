/**
 * Closing-line value (CLV) measurement — SHADOW ONLY.
 *
 * Real-winnings sprint 1 (Dec 23, 2026). Pure functions, no I/O, no schema,
 * no workflow change. Nothing imports this in production paths yet; it exists
 * so entry-vs-closing measurement can be validated before any capture job or
 * selection change is approved.
 *
 * Definitions:
 * - entryOdds: decimal odds available when the pick was published.
 * - closingFairProb: de-vigged market probability of the same selection from
 *   the last pre-kickoff quote (FixtureOddsCache today; a closing archive is
 *   the follow-up).
 * - CLV (probability points): closingFairProb - 1/entryOdds.
 *   Positive = we published at a better price than the market closed.
 * - CLV (odds ratio): entryOdds * closingFairProb - 1. Positive = value.
 */

export type ClvSample = {
  entryOdds: number;
  closingFairProb: number; // 0..1 de-vigged
  won?: boolean | null;
  tier?: "VIP" | "PREMIUM" | "FREE";
  marketType?: string;
};

export function clvEnabled(env: Record<string, string | undefined> = process.env): boolean {
  // Default off. Shadow measurement must be explicitly opted in.
  return env.CLV_MEASUREMENT === "shadow";
}

export function isValidSample(s: ClvSample): boolean {
  return (
    Number.isFinite(s.entryOdds) &&
    s.entryOdds > 1 &&
    Number.isFinite(s.closingFairProb) &&
    s.closingFairProb > 0 &&
    s.closingFairProb < 1
  );
}

export function clvPoints(s: ClvSample): number {
  return s.closingFairProb - 1 / s.entryOdds;
}

export function clvRatio(s: ClvSample): number {
  return s.entryOdds * s.closingFairProb - 1;
}

export type OddsBand = "<1.20" | "1.20-1.34" | "1.35-1.49" | "1.50-1.69" | "1.70-1.99" | "2.00+";

export function oddsBand(entryOdds: number): OddsBand {
  if (entryOdds < 1.2) return "<1.20";
  if (entryOdds < 1.35) return "1.20-1.34";
  if (entryOdds < 1.5) return "1.35-1.49";
  if (entryOdds < 1.7) return "1.50-1.69";
  if (entryOdds < 2) return "1.70-1.99";
  return "2.00+";
}

export type ClvSummary = {
  n: number;
  meanClvPoints: number;
  meanClvRatio: number;
  beatCloseRate: number; // share with CLV > 0
  strike: number | null; // decided picks only
  roiFlat: number | null; // flat 1u at entry odds, decided only
  byBand: Record<string, { n: number; meanClvRatio: number; strike: number | null; roiFlat: number | null }>;
};

function summarise(samples: ClvSample[]) {
  const decided = samples.filter((s) => s.won === true || s.won === false);
  const wins = decided.filter((s) => s.won).length;
  const profit = decided.reduce((acc, s) => acc + (s.won ? s.entryOdds - 1 : -1), 0);
  return {
    strike: decided.length ? wins / decided.length : null,
    roiFlat: decided.length ? profit / decided.length : null,
  };
}

export function summariseClv(input: ClvSample[]): ClvSummary {
  const samples = input.filter(isValidSample);
  const n = samples.length;
  const byBand: ClvSummary["byBand"] = {};
  for (const band of ["<1.20", "1.20-1.34", "1.35-1.49", "1.50-1.69", "1.70-1.99", "2.00+"] as OddsBand[]) {
    const rows = samples.filter((s) => oddsBand(s.entryOdds) === band);
    if (!rows.length) continue;
    byBand[band] = {
      n: rows.length,
      meanClvRatio: rows.reduce((a, s) => a + clvRatio(s), 0) / rows.length,
      ...summarise(rows),
    };
  }
  return {
    n,
    meanClvPoints: n ? samples.reduce((a, s) => a + clvPoints(s), 0) / n : 0,
    meanClvRatio: n ? samples.reduce((a, s) => a + clvRatio(s), 0) / n : 0,
    beatCloseRate: n ? samples.filter((s) => clvRatio(s) > 0).length / n : 0,
    ...summarise(samples),
    byBand,
  };
}

/**
 * Value-odds Premium candidate test (design only, not wired to selection):
 * odds 1.50-2.20 and model edge over de-vigged market > 5pp.
 * Historical caution: Nov 2026 calibration showed realised strike below
 * market in 1.50+ bands, so this must shadow-measure CLV/ROI on >=200
 * settled picks before any live selection change.
 */
export function isValueCandidate(input: {
  entryOdds: number;
  modelProb: number;
  marketFairProb: number;
}): boolean {
  return (
    input.entryOdds >= 1.5 &&
    input.entryOdds <= 2.2 &&
    input.modelProb - input.marketFairProb > 0.05
  );
}
