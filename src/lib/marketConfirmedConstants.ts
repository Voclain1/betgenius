/**
 * Market-Confirmed gate constants, split from marketConfirmed.ts so client
 * components (MarketConfirmedBadge) can state the bar without bundling the
 * gate itself — odds mapping and provider calibration included — into the
 * match page's first-load JS. marketConfirmed.ts re-exports these, so
 * server callers keep one import path.
 */

/** Model must be at least this confident before the market is even consulted. */
export const MC_MIN_MODEL_CONFIDENCE = 75;

/** De-vigged market probability must independently reach the same bar. */
export const MC_MIN_MARKET_PROBABILITY = 75;

/**
 * Maximum absolute distance between model and market, in percentage points.
 *
 * Absolute, not signed: a model 20pp ABOVE the market is not "value" here, it
 * is disagreement, and disagreement is the one thing this pipeline exists to
 * exclude. That is the precise inversion of MIN_VALUE_EDGE_PP.
 */
export const MC_MAX_GAP_PP = 10;

/** Distinct bookmakers that must quote the exact selection. Its own constant, not Bet of the Day's. */
export const MC_MIN_BOOKMAKERS = 5;

/** A quote older than this is not evidence of the current market. */
export const MC_MAX_QUOTE_AGE_MS = 2 * 60 * 60 * 1000;
