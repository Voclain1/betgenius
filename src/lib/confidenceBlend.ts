/**
 * Confidence upgrade — shadow blend. Pure: no database, no network, no API-Football.
 *
 * WHY. Raw LLM confidence is self-reported and uncalibrated (Dec 2026 decline,
 * Brier worse than market). We do NOT abandon the LLM (context: form, news,
 * motivation) nor XGBoost (statistical structure). Final probability blends:
 *   p_final = w_market·p_market + w_llm·p_llm_cal + w_xgb·p_xgb + w_poisson·p_poisson
 * in logit space, weights renormalised over available inputs, then a
 * per-market penalty for historically weak markets (goals markets measured
 * ~53% Dec 2026; calibration artifact Nov 2026: OVER_UNDER −0.32, BTTS −0.26
 * logits). Weights are STARTING priors for shadow scoring only — they must be
 * refit chronologically on settled shadow logs (Brier/log-loss/ECE/CLV)
 * before any live use. Market gets the largest prior: it is the benchmark
 * every other input must beat, not a tie-breaker.
 *
 * Provider calibration: p_llm_cal comes from calibration.ts applyCalibration
 * (hierarchical per-provider Platt + per-market intercept, fitted on settled
 * history). The committed artifact (cal-20261113-1) predates OpenAI and is
 * inactive — refit including openai/groq December rows is step 1 of
 * docs/CONFIDENCE_UPGRADE.md. Unknown providers shrink toward the market.
 *
 * XGBoost/Poisson inputs come from research/forecasting (never real-trained,
 * not live). Until its pre-registered gates pass on a real run, xgb/poisson
 * inputs are simply absent and weights renormalise — no behaviour change.
 *
 * FLAG. CONFIDENCE_BLEND=shadow logs p_final alongside raw confidence.
 * Default off = no-op. Live use requires a separate approval after shadow
 * evidence (≥200 settled, Brier beats raw AND market-blend baseline, ECE≤0.05).
 * Raw confidence is never overwritten.
 */
import { applyCalibration, logit, sigmoid, type CalibrationArtifact } from "./calibration";

export type BlendWeights = { market: number; llm: number; xgb: number; poisson: number };

export const DEFAULT_BLEND_WEIGHTS: BlendWeights = { market: 0.5, llm: 0.3, xgb: 0.15, poisson: 0.05 };

/** Logit penalties for measured-weak markets (artifact Nov 2026 + Dec 2026 evidence). Env-tunable in fit, not by hand live. */
export const WEAK_MARKET_PENALTY: Record<string, number> = {
  OVER_UNDER: -0.32,
  BTTS: -0.26,
  BOTH_TEAMS_TO_SCORE: -0.26,
};

export function confidenceBlendEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.CONFIDENCE_BLEND ?? "").trim().toLowerCase() === "shadow";
}

export type BlendInput = {
  provider: string;
  marketType: string;
  rawConfidence: number; // 0-100 LLM self-report
  marketProbability?: number | null; // 0-100 de-vigged
  xgbProbability?: number | null; // 0-100, absent until XGB gates pass
  poissonProbability?: number | null; // 0-100
  artifact?: CalibrationArtifact | null;
  weights?: Partial<BlendWeights>;
};

export type BlendResult = {
  pFinal: number; // 0-100
  pLlmCalibrated: number;
  inputsUsed: string[];
  weightsUsed: BlendWeights;
  weakMarketPenalty: number;
  unknownProvider: boolean;
};

const clamp100 = (p: number) => Math.min(99, Math.max(1, p));

export function blendConfidence(input: BlendInput): BlendResult {
  const cal = input.artifact
    ? applyCalibration(input.artifact, {
        provider: input.provider,
        marketType: input.marketType,
        rawConfidence: input.rawConfidence,
        marketProbability: input.marketProbability ?? undefined,
      })
    : null;
  const pLlm = clamp100((cal ? cal.modelOnly : input.rawConfidence / 100) * 100);
  const unknownProvider = !!input.artifact && !(input.provider.toLowerCase() in (input.artifact.modelOnly.providers ?? {}));

  const w: BlendWeights = { ...DEFAULT_BLEND_WEIGHTS, ...input.weights };
  // Unknown provider (e.g. openai before refit): trust LLM less, market more.
  if (unknownProvider && input.marketProbability != null) {
    w.market += w.llm / 2;
    w.llm /= 2;
  }
  const parts: Array<[keyof BlendWeights, number]> = [["llm", pLlm]];
  if (input.marketProbability != null) parts.push(["market", clamp100(input.marketProbability)]);
  if (input.xgbProbability != null) parts.push(["xgb", clamp100(input.xgbProbability)]);
  if (input.poissonProbability != null) parts.push(["poisson", clamp100(input.poissonProbability)]);

  const totalW = parts.reduce((s, [k]) => s + w[k], 0) || 1;
  const weightsUsed: BlendWeights = { market: 0, llm: 0, xgb: 0, poisson: 0 };
  let z = 0;
  for (const [k, p] of parts) {
    weightsUsed[k] = w[k] / totalW;
    z += weightsUsed[k] * logit(p / 100);
  }
  // Artifact modelOnly already carries the per-market shift — never double-penalise.
  const artifactHasMarket = !!input.artifact && input.marketType in (input.artifact.modelOnly.markets ?? {});
  const penalty = artifactHasMarket ? 0 : (WEAK_MARKET_PENALTY[input.marketType.toUpperCase()] ?? 0);
  z += penalty;
  return {
    pFinal: clamp100(sigmoid(z) * 100),
    pLlmCalibrated: pLlm,
    inputsUsed: parts.map(([k]) => k),
    weightsUsed,
    weakMarketPenalty: penalty,
    unknownProvider,
  };
}

/** Chronological shadow evaluation: does p_final beat raw and market alone? */
export function evaluateBlend(
  rows: ReadonlyArray<{ pFinal: number; rawConfidence: number; marketProbability?: number | null; won: boolean }>,
): { n: number; brierFinal: number; brierRaw: number; brierMarket: number | null } {
  const brier = (ps: number[]) =>
    rows.length ? ps.reduce((s, p, i) => s + (p / 100 - (rows[i].won ? 1 : 0)) ** 2, 0) / rows.length : NaN;
  const withMarket = rows.filter((r) => r.marketProbability != null);
  return {
    n: rows.length,
    brierFinal: brier(rows.map((r) => r.pFinal)),
    brierRaw: brier(rows.map((r) => r.rawConfidence)),
    brierMarket: withMarket.length
      ? withMarket.reduce((s, r) => s + ((r.marketProbability as number) / 100 - (r.won ? 1 : 0)) ** 2, 0) / withMarket.length
      : null,
  };
}
