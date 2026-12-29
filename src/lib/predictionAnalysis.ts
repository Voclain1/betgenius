/**
 * Structured analysis stored on Prediction.analysisJson.
 *
 * Same build/parse pair as src/lib/ai/context.ts, and for the same reason: the
 * column is opaque Json, so the only thing keeping writers and readers agreed
 * is that both go through here.
 *
 * Scope is deliberately narrow. This holds the analysis *interpretation* only —
 * bullet points written about evidence it was shown, plus the correct-score
 * companion below. Every fact on the match page (form, availability,
 * standings, h2h, statistics) is rendered from the enrichment caches instead,
 * so nothing here is load-bearing: a prediction with no analysisJson renders a
 * slightly shorter page, never a wrong one.
 */

/**
 * The correct-score companion: one exact scoreline from the SAME analysis
 * call as the primary pick, stored here rather than as its own Prediction
 * row. A CORRECT_SCORE row would leak into category feeds, accumulators and
 * digests; a field inside analysisJson cannot. The Correct Score hub and the
 * Today/Featured column read it back off published free rows
 * (src/lib/marketPredictions.ts). It is never a paid pick and never counts
 * in the track record.
 */
export type CorrectScoreField = {
  home: number;
  away: number;
  /** Honest exact-score probability, 1-30. A scoreline is never likely. */
  confidence: number;
  reasoning: string;
};

/** Above this a stated exact-score confidence is not honest, so the field is dropped, not clamped. */
export const CORRECT_SCORE_MAX_CONFIDENCE = 30;
const MAX_SCORE = 9;
const MAX_REASONING_LENGTH = 800;

/**
 * Narrow an unknown value into a correct-score field, or null. Malformed
 * input is dropped whole — the companion must never sink the primary pick,
 * so nothing here throws and nothing is repaired into a different scoreline.
 */
export function sanitizeCorrectScore(raw: unknown): CorrectScoreField | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const { home, away, confidence, reasoning } = c;
  if (!Number.isInteger(home) || !Number.isInteger(away)) return null;
  if ((home as number) < 0 || (away as number) < 0 || (home as number) > MAX_SCORE || (away as number) > MAX_SCORE) return null;
  if (typeof confidence !== "number" || !Number.isFinite(confidence)) return null;
  const rounded = Math.round(confidence);
  if (rounded < 1 || rounded > CORRECT_SCORE_MAX_CONFIDENCE) return null;
  if (typeof reasoning !== "string") return null;
  const text = reasoning.replace(/[*`#]/g, "").replace(/\s+/g, " ").trim();
  if (!text || text.length > MAX_REASONING_LENGTH) return null;
  return { home: home as number, away: away as number, confidence: rounded, reasoning: text };
}

/** The stored companion on an analysisJson value, or null when absent/malformed. */
export function storedCorrectScore(raw: unknown): CorrectScoreField | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Partial<PredictionAnalysis>;
  if (a.v !== 1) return null;
  return sanitizeCorrectScore(a.correctScore);
}

/** Bullets are the model's own reading of the digest — capped so one long list can't become the page. */
const MAX_KEY_FACTORS = 6;
/** Longer than this is a paragraph, not a factor, and is dropped rather than truncated mid-sentence. */
const MAX_FACTOR_LENGTH = 240;

export type PredictionAnalysis = {
  /** Schema marker, so a future shape change is detectable rather than mis-read. */
  v: 1;
  keyFactors: string[];
  /** Present only when the analysis call returned a usable companion. */
  correctScore?: CorrectScoreField;
};

/** Narrow whatever the model returned into the stored shape. Junk entries are dropped, not repaired. */
export function buildAnalysis(output: { keyFactors?: unknown; correctScore?: unknown }): PredictionAnalysis {
  const raw = Array.isArray(output.keyFactors) ? output.keyFactors : [];
  const keyFactors = raw
    .filter((f): f is string => typeof f === "string")
    .map((f) => f.trim())
    .filter((f) => f.length > 0 && f.length <= MAX_FACTOR_LENGTH)
    .slice(0, MAX_KEY_FACTORS);
  const correctScore = sanitizeCorrectScore(output.correctScore);
  return { v: 1, keyFactors, ...(correctScore ? { correctScore } : {}) };
}

/**
 * Read Prediction.analysisJson back.
 *
 * Returns null for anything unusable — absent (rows predating the column, or
 * predating the backfill), a different version marker, or an empty factor list.
 * Callers render nothing for null rather than an empty block: "no key factors"
 * is not a statement worth making on the page. The companion has its own
 * reader (storedCorrectScore) so it still surfaces when no factors survived.
 */
export function parseAnalysis(raw: unknown): PredictionAnalysis | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Partial<PredictionAnalysis>;
  if (a.v !== 1) return null;
  if (!Array.isArray(a.keyFactors)) return null;
  const keyFactors = a.keyFactors.filter((f): f is string => typeof f === "string" && f.trim().length > 0);
  if (keyFactors.length === 0) return null;
  const correctScore = sanitizeCorrectScore(a.correctScore);
  return { v: 1, keyFactors, ...(correctScore ? { correctScore } : {}) };
}
