import { randomInt } from "node:crypto";

/**
 * Member referral — the pure rules. No database, no request: everything here
 * is asserted directly by scripts/check-referral.ts. The database half lives
 * in lib/referralService.ts and lib/referralSweep.ts; docs/REFERRAL.md is
 * the whole design.
 *
 * The offer, as shown on /dashboard/referral: a friend who joins with a
 * member's link and pays for VIP or Premium (first payment only) gets 3
 * extra days on the tier they bought; the member gets 7 extra days stacked
 * on their access (or 7 days of VIP if they are free or lapsed). Rewards
 * land 48 hours after the qualifying payment clears. A member can earn at
 * most 12 free weeks per calendar year; past the cap the friend still gets
 * their 3 days. A refunded qualifying payment claws both rewards back.
 */

export const REFERRAL_COOKIE = "bg_ref";
/** How long /r/[code] remembers who sent a visitor. */
export const REFERRAL_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const REFERRER_REWARD_DAYS = 7;
export const REFERRED_REWARD_DAYS = 3;
export const REWARD_DELAY_MS = 48 * 60 * 60 * 1000;
/** Free weeks a referrer can earn per calendar year (Africa/Lagos). */
export const REFERRER_YEARLY_WEEK_CAP = 12;
/**
 * A claim is only accepted for a genuinely new account. The cookie lives 30
 * days, but an account created long before the claim (an existing member
 * signing in with Google after clicking someone's link) is not a referral.
 * Seven days leaves room for a slow first sign-in without opening the door
 * to backfilling old accounts.
 */
export const CLAIM_ACCOUNT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Attribution kinds. MEMBER is the only kind today; the column exists so a
 *  future partner/affiliate programme cannot be confused with this one. */
export type ReferralKind = "MEMBER";
/**
 * PENDING     claimed at sign-up, no qualifying first payment yet
 * QUALIFIED   first payment qualifies; reward due at rewardDueAt (+48h)
 * REWARDED    both extensions applied exactly once
 * REJECTED    flagged and closed (excluded first payment, abuse checks)
 * CLAWED_BACK qualifying payment refunded/reversed; rewards removed
 */
export type ReferralStatus = "PENDING" | "QUALIFIED" | "REWARDED" | "REJECTED" | "CLAWED_BACK";

/** Same unambiguous alphabet as manual payment codes: no 0/O, 1/I/L. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const REFERRAL_CODE_PATTERN = /^BG-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

export function newReferralCode(pick: (n: number) => number = randomInt): string {
  let out = "BG-";
  for (let i = 0; i < 6; i++) out += ALPHABET[pick(ALPHABET.length)];
  return out;
}

/** Codes are shared by hand (WhatsApp, screenshots): accept any case and
 *  surrounding whitespace, store and compare only the canonical form. */
export function normalizeReferralCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  return REFERRAL_CODE_PATTERN.test(code) ? code : null;
}

/**
 * The address a mailbox actually delivers to, for the self-referral check.
 * Gmail ignores dots and +tags and googlemail.com is gmail.com; without
 * this, one person with one inbox is an unlimited supply of "friends".
 * Other providers keep their dots and tags — they can be distinct boxes.
 */
export function normalizeEmailForReferral(raw: string): string {
  const email = raw.trim().toLowerCase();
  const at = email.lastIndexOf("@");
  if (at < 1) return email;
  let local = email.slice(0, at);
  let domain = email.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") {
    local = local.split("+")[0].replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

export type ClaimRejection =
  | "SELF_REFERRAL"
  | "SAME_NORMALIZED_EMAIL"
  | "ACCOUNT_TOO_OLD"
  | "REFERRER_NOT_OLDER"
  | "PRIOR_PAYMENT";

/**
 * Whether a sign-up may be attributed to a referrer. Pure so every refusal
 * is asserted without a database. `hasPriorPayment` is resolved by the
 * caller from the payment ledger: a friend who has already paid once is
 * not a new customer, whatever link they clicked afterwards.
 */
export function claimRejection(input: {
  referrerId: string;
  referrerEmail: string;
  referrerCreatedAt: Date;
  referredId: string;
  referredEmail: string;
  referredCreatedAt: Date;
  hasPriorPayment: boolean;
  now: Date;
}): ClaimRejection | null {
  if (input.referrerId === input.referredId) return "SELF_REFERRAL";
  if (normalizeEmailForReferral(input.referrerEmail) === normalizeEmailForReferral(input.referredEmail)) {
    return "SAME_NORMALIZED_EMAIL";
  }
  if (input.now.getTime() - input.referredCreatedAt.getTime() > CLAIM_ACCOUNT_MAX_AGE_MS) {
    return "ACCOUNT_TOO_OLD";
  }
  // The link must predate the friend: a code minted after the friend joined
  // cannot have brought them here.
  if (input.referrerCreatedAt.getTime() >= input.referredCreatedAt.getTime()) {
    return "REFERRER_NOT_OLDER";
  }
  if (input.hasPriorPayment) return "PRIOR_PAYMENT";
  return null;
}

/** Gateways whose granted payment can qualify a referral. Bank transfer and
 *  USDT are admin-approved manual payments and never qualify — they are
 *  flagged on the attribution instead (see referralSweep). A comped/free
 *  grant has no ledger row at all and likewise never qualifies. */
export const QUALIFYING_PROVIDERS = ["PAYSTACK", "FLUTTERWAVE", "KORAPAY", "BACHS"] as const;
export const EXCLUDED_PROVIDERS = ["BANK", "USDT"] as const;

export type QualifyingDecision =
  | { qualifies: true }
  | { qualifies: false; reason: "EXCLUDED_PROVIDER" | "NOT_GRANTED" | "NOT_PAID_TIER" | "NO_AMOUNT" | "REFUNDED" };

export function qualifyingPaymentDecision(payment: {
  provider: string;
  tier: string | null;
  amountKobo: number | null;
  status: string;
  entitlementGrantedAt: Date | null;
}): QualifyingDecision {
  if (payment.status === "refunded" || payment.status === "reversed") {
    return { qualifies: false, reason: "REFUNDED" };
  }
  if (!(QUALIFYING_PROVIDERS as readonly string[]).includes(payment.provider)) {
    return { qualifies: false, reason: "EXCLUDED_PROVIDER" };
  }
  if (!payment.entitlementGrantedAt) return { qualifies: false, reason: "NOT_GRANTED" };
  if (payment.tier !== "VIP" && payment.tier !== "PREMIUM") {
    return { qualifies: false, reason: "NOT_PAID_TIER" };
  }
  if (!payment.amountKobo || payment.amountKobo <= 0) return { qualifies: false, reason: "NO_AMOUNT" };
  return { qualifies: true };
}

/** Start of the Africa/Lagos calendar year containing `now`, as a UTC
 *  instant. Lagos is UTC+1 year-round, so the year starts 31 Dec 23:00 UTC. */
export function lagosYearStart(now: Date): Date {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000);
  return new Date(Date.UTC(lagos.getUTCFullYear(), 0, 1) - 60 * 60 * 1000);
}

/**
 * What a reward pays out. The yearly cap counts free WEEKS already rewarded
 * this Lagos year; at the cap the referrer gets nothing more this year and
 * the friend still gets their 3 days — the cap is on earning, not on
 * inviting.
 */
export function rewardPlan(referrerWeeksEarnedThisYear: number): {
  referrerDays: number;
  referredDays: number;
  referrerCapped: boolean;
} {
  const capped = referrerWeeksEarnedThisYear >= REFERRER_YEARLY_WEEK_CAP;
  return {
    referrerDays: capped ? 0 : REFERRER_REWARD_DAYS,
    referredDays: REFERRED_REWARD_DAYS,
    referrerCapped: capped,
  };
}

export type SubscriptionSnapshot = {
  tier: string;
  status: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
} | null;

const DAY_MS = 24 * 60 * 60 * 1000;

function hasLivePaidPeriod(sub: SubscriptionSnapshot, now: Date): boolean {
  return (
    !!sub &&
    (sub.tier === "VIP" || sub.tier === "PREMIUM") &&
    sub.status === "ACTIVE" &&
    (sub.currentPeriodEnd == null || sub.currentPeriodEnd.getTime() > now.getTime())
  );
}

/**
 * The subscription write a reward extension makes.
 *
 * Stacked, never restarted: a live paid period grows from its current end
 * (renewing early must not throw paid days away — the same rule
 * nextPaidPeriod enforces for payments). A free or lapsed referrer gets
 * `days` of VIP from now. A live period with NO end (a comped grant) is
 * already unbounded, so it is left exactly as it is and the days are
 * recorded on the attribution only — writing an end would cap access that
 * was granted without one.
 *
 * `fallbackTier` is the tier a lapsed/free account is raised to: VIP for a
 * referrer, the tier the friend bought for the friend.
 */
export function rewardExtension(
  sub: SubscriptionSnapshot,
  days: number,
  fallbackTier: "VIP" | "PREMIUM",
  now: Date,
): { tier: string; status: string; currentPeriodStart: Date; currentPeriodEnd: Date } | null {
  if (days <= 0) return null;
  if (hasLivePaidPeriod(sub, now)) {
    if (sub!.currentPeriodEnd == null) return null; // unbounded comp: nothing to extend
    return {
      tier: sub!.tier,
      status: "ACTIVE",
      currentPeriodStart: sub!.currentPeriodStart ?? now,
      currentPeriodEnd: new Date(sub!.currentPeriodEnd.getTime() + days * DAY_MS),
    };
  }
  return {
    tier: fallbackTier,
    status: "ACTIVE",
    currentPeriodStart: now,
    currentPeriodEnd: new Date(now.getTime() + days * DAY_MS),
  };
}

/**
 * The subscription write a clawback makes: the rewarded days come back off
 * the period end. Days bought since stack on top, so subtracting from the
 * end removes exactly the reward and nothing the member paid for. If the
 * subtraction lands in the past the row simply reads EXPIRED through
 * lib/entitlement; the tier is left standing for the record. An unbounded
 * (null-end) period was never extended, so there is nothing to take back.
 */
export function clawbackExtension(
  sub: SubscriptionSnapshot,
  days: number,
): { currentPeriodEnd: Date } | null {
  if (days <= 0 || !sub || sub.currentPeriodEnd == null) return null;
  return { currentPeriodEnd: new Date(sub.currentPeriodEnd.getTime() - days * DAY_MS) };
}

/** Friend's address as the referrer may see it: enough to recognise who
 *  joined, never the full address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  const local = email.slice(0, at);
  const shown = local.slice(0, Math.min(2, local.length));
  return `${shown}***@${email.slice(at + 1)}`;
}
