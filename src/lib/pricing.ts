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
  PREMIUM: { ngn: 29_900, usd: 21 },
};

/**
 * What Paystack is told to charge, in kobo.
 *
 * Derived here and used server-side only. The checkout amount used to be
 * posted from the browser alongside the tier, which meant the price was
 * whatever the client said it was — a visitor could buy Premium for one
 * naira by editing the request. The amount now comes from the tier and the
 * table above, and the request body's own amount (if any) is ignored.
 */
export function koboFor(tier: PaidTier): number {
  return PLAN_PRICING[tier].ngn * 100;
}

/**
 * November 2026 price experiment. Pending transactions from the previous
 * prices can settle after deployment and must retain their original quote.
 * Current checkouts carry version p2 in their server-minted reference.
 * Legacy Paystack-minted references also retain the old quote.
 * For future pricing experiments, add a NEW immutable reference version.
 */
export const PREVIOUS_PLAN_NGN: Record<PaidTier, number> = {
  VIP: 20_000,
  PREMIUM: 50_000,
};
export const CHECKOUT_PRICE_VERSION = "p2";
const VERSIONED_REFERENCE = /^(bg|fw|kp|bc)_(VIP|PREMIUM)_(p2_)?[0-9a-f]{32}$/;

export function koboForCheckoutReference(tier: PaidTier, reference: string | null | undefined): number {
  const match = VERSIONED_REFERENCE.exec(reference ?? "");
  if (match && match[2] !== tier) return Number.NaN; // reject a reference for a different tier
  return (match?.[3] ? PLAN_PRICING[tier].ngn : PREVIOUS_PLAN_NGN[tier]) * 100;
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
