import { prisma } from "@/lib/prisma";
import {
  claimRejection,
  newReferralCode,
  normalizeReferralCode,
  REFERRAL_COOKIE,
} from "@/lib/referral";

/**
 * Member referral — the database half of claiming. Rules are pure in
 * lib/referral.ts; qualification and rewards are swept in
 * lib/referralSweep.ts. See docs/REFERRAL.md.
 *
 * Every entry point here is best-effort by contract: a referral must never
 * break registration or sign-in, so callers wrap these in try/catch and a
 * failure simply means no attribution was recorded.
 */

/** The referral code a request arrived with, from its Cookie header. */
export function referralCodeFromCookieHeader(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 1) continue;
    if (part.slice(0, eq).trim() === REFERRAL_COOKIE) {
      return normalizeReferralCode(decodeURIComponent(part.slice(eq + 1).trim()));
    }
  }
  return null;
}

/**
 * The member's own code, minted on first use. Compare-and-set on the null
 * so two first visits mint one code, not two; a collision with another
 * member's code (unique column) retries with a fresh draw.
 */
export async function ensureReferralCode(userId: string, db = prisma): Promise<string> {
  const existing = await db.user.findUnique({ where: { id: userId }, select: { referralCode: true } });
  if (existing?.referralCode) return existing.referralCode;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newReferralCode();
    try {
      const claimed = await db.user.updateMany({
        where: { id: userId, referralCode: null },
        data: { referralCode: code },
      });
      if (claimed.count === 1) return code;
      const winner = await db.user.findUnique({ where: { id: userId }, select: { referralCode: true } });
      if (winner?.referralCode) return winner.referralCode;
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "P2002") continue; // code taken: redraw
      throw error;
    }
  }
  throw new Error("Could not mint a referral code");
}

export type ClaimOutcome =
  | { outcome: "CLAIMED" }
  | { outcome: "ALREADY_CLAIMED" }
  | { outcome: "NO_CODE" }
  | { outcome: "UNKNOWN_CODE" }
  | { outcome: "REJECTED"; reason: string };

/**
 * Attribute a new account to the member whose link brought them. One
 * attribution per referred account, ever (unique column): a second claim —
 * another link, a repeat sign-in, the register route racing the dashboard
 * fallback — finds the row and changes nothing.
 */
export async function claimReferral(
  input: { referredUserId: string; code: string | null; now?: Date },
  db = prisma,
): Promise<ClaimOutcome> {
  const code = normalizeReferralCode(input.code);
  if (!code) return { outcome: "NO_CODE" };
  const now = input.now ?? new Date();

  const already = await db.referralAttribution.findUnique({
    where: { referredUserId: input.referredUserId },
    select: { id: true },
  });
  if (already) return { outcome: "ALREADY_CLAIMED" };

  const [referrer, referred] = await Promise.all([
    db.user.findUnique({
      where: { referralCode: code },
      select: { id: true, email: true, createdAt: true },
    }),
    db.user.findUnique({
      where: { id: input.referredUserId },
      select: { id: true, email: true, createdAt: true },
    }),
  ]);
  if (!referrer) return { outcome: "UNKNOWN_CODE" };
  if (!referred) return { outcome: "REJECTED", reason: "NO_SUCH_USER" };

  // No prior payment, by any route: a granted ledger row, or an approved
  // manual payment whose ledger row may predate the ledger. A comped paid
  // tier with no payment behind it is also not a new customer.
  const [grantedPayment, approvedManual, subscription] = await Promise.all([
    db.paymentAttempt.findFirst({
      where: { userId: referred.id, entitlementGrantedAt: { not: null } },
      select: { id: true },
    }),
    db.manualPayment.findFirst({
      where: { userId: referred.id, status: "APPROVED" },
      select: { id: true },
    }),
    db.subscription.findUnique({
      where: { userId: referred.id },
      select: { tier: true, lastPaymentRef: true },
    }),
  ]);
  const hasPriorPayment =
    !!grantedPayment ||
    !!approvedManual ||
    !!subscription?.lastPaymentRef ||
    subscription?.tier === "VIP" ||
    subscription?.tier === "PREMIUM";

  const rejection = claimRejection({
    referrerId: referrer.id,
    referrerEmail: referrer.email,
    referrerCreatedAt: referrer.createdAt,
    referredId: referred.id,
    referredEmail: referred.email,
    referredCreatedAt: referred.createdAt,
    hasPriorPayment,
    now,
  });
  if (rejection) return { outcome: "REJECTED", reason: rejection };

  try {
    await db.referralAttribution.create({
      data: {
        kind: "MEMBER",
        referrerId: referrer.id,
        referredUserId: referred.id,
        code,
        status: "PENDING",
      },
    });
    return { outcome: "CLAIMED" };
  } catch (error) {
    // The unique referredUserId: a racing claim won. That is the design,
    // not an error.
    if ((error as { code?: string } | null)?.code === "P2002") return { outcome: "ALREADY_CLAIMED" };
    throw error;
  }
}

/** Claim from a raw Cookie header; the shape every auth entry point has. */
export async function claimReferralFromCookieHeader(
  referredUserId: string,
  cookieHeader: string | null | undefined,
  db = prisma,
): Promise<ClaimOutcome> {
  return claimReferral({ referredUserId, code: referralCodeFromCookieHeader(cookieHeader) }, db);
}
