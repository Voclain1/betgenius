/**
 * Provider-calibrated confidence for the PAID floors. Pure: no database, no
 * network, no imports, so every paid gate can read it.
 *
 * WHY. The VIP 75 / PREMIUM 80 floors were measured on Gemini-era output.
 * Providers state confidence on different scales: over Aug–Nov 2026 Gemini's
 * ordinary picks averaged 74.2 and Claude's 66.6 on comparable fixtures, while
 * their error against the market was about the same (see the header of
 * src/lib/calibration.ts; scripts/measure-paid-performance.ts section F).
 * Since Claude became primary, ordinary picks at raw 75+ fell from ~50% to
 * ~6% (src/lib/ai/analysis.ts) — a scale shift, not shown skill loss. A raw
 * floor therefore empties the paid tiers whenever a lower-scale provider
 * answers, which is exactly the dry-day failure this module closes.
 *
 * WHAT. Raw confidence is mapped onto the Gemini reference scale by a
 * per-provider offset, and the EXISTING floors (75/80), market band, gap,
 * bookmaker and freshness gates then apply to the calibrated number
 * unchanged. Nothing about the bar is relaxed: a Claude 68 is treated as the
 * Gemini 75 it measurably corresponds to, and it must still be confirmed by
 * a fresh 75–87% market quote from 5+ books within 10pp.
 *
 * OFFSETS.
 *   gemini     0   the reference scale the floors were measured on.
 *   anthropic +7   measured mean gap 74.2 − 66.6 = 7.6, rounded DOWN to 7 so
 *                  the mapping never overstates. Raw 68 ≈ calibrated 75.
 *   openai    +3   PROVISIONAL, UNMEASURED. OpenAI joined the chain 21 Dec
 *                  2026 with no settled paid sample. +3 is deliberately
 *                  conservative (less than half the measured Claude gap):
 *                  it lets a strong OpenAI draft reach VIP without assuming
 *                  a scale nobody has measured. Re-fit from
 *                  measure-paid-performance once OpenAI has settled volume.
 *   groq      +3   PROVISIONAL, UNMEASURED, same reasoning as openai.
 *   anything else / unknown / legacy: 0. An unidentified provider earns no
 *                  offset; the raw floor applies exactly as before.
 *
 * Raw confidence is never overwritten anywhere: calibration is computed at
 * gate time from the recorded model identity (AIJob.model, "provider:model")
 * and the stored number stays the provider's own.
 *
 * ROLLBACK. PAID_PROVIDER_CALIBRATION=off restores raw floors everywhere
 * with no deploy. Per-provider override: PAID_CONF_OFFSET_<PROVIDER>=<n>
 * (clamped to −10..+12) for re-fitting without a code change.
 */

export const PAID_CONFIDENCE_OFFSETS: Readonly<Record<string, number>> = {
  gemini: 0,
  anthropic: 7,
  openai: 3,
  groq: 3,
};

/** Providers whose offset is provisional until settled volume is measured. */
export const PAID_CONFIDENCE_UNMEASURED: readonly string[] = ["openai", "groq"];

/**
 * Provider identity from a recorded model string ("anthropic:claude-haiku-5-5"
 * -> "anthropic"). A bare provider name passes through. Anything unusable is
 * null, which earns no offset. Mirrors providerOf in src/lib/calibration.ts,
 * restated so this module stays import-light.
 */
export function paidProviderOf(model: string | null | undefined): string | null {
  if (!model) return null;
  const head = model.includes(":") ? model.split(":")[0] : model;
  const provider = head.trim().toLowerCase();
  return provider && provider !== "legacy" ? provider : null;
}

/** The offset for one provider under `env`. Unknown provider: 0. */
export function paidConfidenceOffset(
  model: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): number {
  if ((env.PAID_PROVIDER_CALIBRATION ?? "").trim().toLowerCase() === "off") return 0;
  const provider = paidProviderOf(model);
  if (!provider) return 0;
  const override = env[`PAID_CONF_OFFSET_${provider.toUpperCase()}`];
  if (override !== undefined && override.trim() !== "" && Number.isFinite(Number(override))) {
    return Math.min(12, Math.max(-10, Number(override)));
  }
  return PAID_CONFIDENCE_OFFSETS[provider] ?? 0;
}

/**
 * Raw confidence on the Gemini reference scale, clamped to 0–100.
 * Non-finite input passes through untouched so existing invalid-input
 * handling in each gate still decides.
 */
export function calibratedPaidConfidence(
  rawConfidence: number,
  model: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): number {
  if (!Number.isFinite(rawConfidence)) return rawConfidence;
  return Math.min(100, Math.max(0, rawConfidence + paidConfidenceOffset(model, env)));
}
