import type { SubscriptionTier } from "@/lib/enums";

/**
 * Subscription pricing — the single source of truth for what a plan costs.
 *
 * NGN is the currency we actually charge in. USD is a reference figure shown
 * beside it so a non-Nigerian visitor can size the price up; it is NOT a
 * second checkout currency and is never converted, sent to Paystack, or used
 * in any calculation. Paystack bills the naira amount regardless of which
 * number the visitor read. (Real multi-currency checkout is the deferred
 * crypto initiative, not this.)
 *
 * The USD figures are fixed reference prices set alongside the naira ones,
 * not a live FX conversion — they don't move with the exchange rate, and
 * they're set here deliberately rather than derived.
 */
export type PaidTier = Extract<SubscriptionTier, "VIP" | "PREMIUM">;

export const PLAN_PRICING: Record<PaidTier, { ngn: number; usd: number }> = {
  VIP: { ngn: 14_900, usd: 11 },
  PREMIUM: { ngn: 24_900, usd: 18 },
};

/**
 * Access durations sold for each tier. One payment buys the whole period;
 * nothing renews automatically. Two weeks is exactly half the monthly
 * price (the low-friction entry); six months saves about 16% against six
 * monthly payments and a year about 27% against twelve.
 */
export type PlanDuration = "14d" | "30d" | "6mo" | "1yr";

export const PLAN_DURATIONS: { id: PlanDuration; days: number; label: string; shortLabel: string; saving: string | null }[] = [
  { id: "14d", days: 14, label: "2 weeks", shortLabel: "14 days", saving: null },
  { id: "30d", days: 30, label: "1 month", shortLabel: "30 days", saving: null },
  { id: "6mo", days: 180, label: "6 months", shortLabel: "180 days", saving: "Save about 16%" },
  { id: "1yr", days: 365, label: "1 year", shortLabel: "365 days", saving: "Save about 27%" },
];

export function isPlanDuration(value: unknown): value is PlanDuration {
  return value === "14d" || value === "30d" || value === "6mo" || value === "1yr";
}

export function planDurationDays(duration: PlanDuration): number {
  return PLAN_DURATIONS.find((d) => d.id === duration)!.days;
}

export function planDurationLabel(duration: PlanDuration): string {
  return PLAN_DURATIONS.find((d) => d.id === duration)!.label;
}

export const PLAN_OPTION_PRICING: Record<PaidTier, Record<PlanDuration, { ngn: number; usd: number }>> = {
  VIP: {
    "14d": { ngn: 7_450, usd: 6 },
    "30d": PLAN_PRICING.VIP,
    "6mo": { ngn: 74_900, usd: 55 },
    "1yr": { ngn: 129_900, usd: 99 },
  },
  PREMIUM: {
    "14d": { ngn: 12_450, usd: 9 },
    "30d": PLAN_PRICING.PREMIUM,
    "6mo": { ngn: 124_900, usd: 90 },
    "1yr": { ngn: 219_900, usd: 160 },
  },
};

export function priceFor(tier: PaidTier, duration: PlanDuration = "30d"): { ngn: number; usd: number } {
  return PLAN_OPTION_PRICING[tier][duration];
}

/**
 * What Paystack is told to charge, in kobo.
 *
 * Derived here and used server-side only. The checkout amount used to be
 * posted from the browser alongside the tier, which meant the price was
 * whatever the client said it was — a visitor could buy Premium for one
 * naira by editing the request. The amount now comes from the tier and the
 * table above, and the request body's own amount (if any) is ignored.
 */
export function koboFor(tier: PaidTier, duration: PlanDuration = "30d"): number {
  return priceFor(tier, duration).ngn * 100;
}

/**
 * Price versions carried in server-minted checkout references, so a pending
 * checkout always settles at the quote it was created with:
 *   - no version: the original monthly prices (VIP 20,000 / Premium 50,000)
 *   - p2: monthly only, VIP 14,900 / Premium 29,900
 *   - p3: current table, with the duration encoded (p3_14d, p3_30d, ...)
 * For future pricing changes, add a NEW immutable reference version.
 */
export const PREVIOUS_PLAN_NGN: Record<PaidTier, number> = {
  VIP: 20_000,
  PREMIUM: 50_000,
};
export const P2_PLAN_NGN: Record<PaidTier, number> = {
  VIP: 14_900,
  PREMIUM: 29_900,
};
export const CHECKOUT_PRICE_VERSION = "p3";
const VERSIONED_REFERENCE = /^(bg|fw|kp|bc)_(VIP|PREMIUM)_(?:(p3)_(14d|30d|6mo|1yr)_|(p2)_)?[0-9a-f]{32}$/;

export function koboForCheckoutReference(tier: PaidTier, reference: string | null | undefined): number {
  const match = VERSIONED_REFERENCE.exec(reference ?? "");
  if (match && match[2] !== tier) return Number.NaN; // reject a reference for a different tier
  if (match?.[3] === "p3") return priceFor(tier, match[4] as PlanDuration).ngn * 100;
  if (match?.[5] === "p2") return P2_PLAN_NGN[tier] * 100;
  return PREVIOUS_PLAN_NGN[tier] * 100;
}

/** The duration a checkout reference was minted for; older references are monthly. */
export function durationFromCheckoutReference(reference: string | null | undefined): PlanDuration | null {
  const match = VERSIONED_REFERENCE.exec(reference ?? "");
  if (!match) return null;
  return match[3] === "p3" ? (match[4] as PlanDuration) : "30d";
}

export function durationDaysFromCheckoutReference(reference: string | null | undefined): number {
  const duration = durationFromCheckoutReference(reference);
  return duration ? planDurationDays(duration) : 30;
}

/** Format the primary NGN charge. */
export function formatNgn(ngn: number): string {
  return `₦${ngn.toLocaleString("en-NG")}`;
}

/** "$15" — the secondary reference figure. */
export function formatUsd(usd: number): string {
  return `$${usd.toLocaleString("en-US")}`;
}

/**
 * What each paid plan IS, for any surface that offers one.
 *
 * Lifted out of the pricing page when the post-signup modal became a second
 * place a visitor can buy from. Two hand-kept feature lists would drift the
 * first time a plan changed, and the version a new user saw at the moment they
 * decided to pay is the worst one to have gone stale.
 *
 * `headline` is the short form — the modal has room for three lines, not six,
 * and a truncated copy of the full list reads like an omission rather than a
 * summary. The full `features` list stays the pricing page's.
 */
export const PLAN_TIERS: {
  id: PaidTier;
  name: string;
  glyph: string;
  features: string[];
  headline: string[];
  color: string;
  accent: string;
}[] = [
  {
    id: "VIP",
    name: "VIP",
    glyph: "★",
    features: ["All Free tips", "VIP category (locked to others)", "Bet builder + StatsPad"],
    headline: ["VIP-only predictions", "Bet Builder + StatsPad"],
    color: "border-vip/40",
    accent: "text-vip",
  },
  {
    id: "PREMIUM",
    name: "Premium",
    glyph: "◆",
    features: ["Everything in VIP", "Premium category tips", "In-depth match previews", "Priority support"],
    headline: ["Everything in VIP", "Premium tips + deep previews", "Priority support"],
    color: "border-premium/40",
    accent: "text-premium",
  },
];

/** Duration bought for an amount, for manual payments whose code carries none. */
export function durationDaysForAmount(tier: PaidTier, ngn: number): number {
  for (const d of PLAN_DURATIONS) if (PLAN_OPTION_PRICING[tier][d.id].ngn === ngn) return d.days;
  return 30;
}
