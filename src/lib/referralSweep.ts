import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import {
  clawbackExtension,
  lagosYearStart,
  qualifyingPaymentDecision,
  REWARD_DELAY_MS,
  rewardExtension,
  rewardPlan,
  type SubscriptionSnapshot,
} from "@/lib/referral";

/**
 * Member referral — qualification, reward and clawback, swept from the
 * notifications dispatch cron (every two minutes) exactly as email and
 * odds capture ride it: no new scheduler entry, failures isolated so a
 * referral problem can never block dispatch. See docs/REFERRAL.md.
 *
 * Qualification is DERIVED, never hooked into a payment path. The sweep
 * reads the friend's first granted ledger row (PaymentAttempt with
 * entitlementGrantedAt set — the exactly-once grant ledger every provider
 * writes) and decides from that row alone. No webhook, callback or admin
 * approval can therefore grant a referral twice, miss one, or be slowed
 * by one; and a payment path added later qualifies automatically if it
 * writes the ledger.
 *
 * Exactly-once, three ways:
 *   - qualifyingPaymentRef is unique: one payment qualifies one referral.
 *   - Every status move is a compare-and-set on the status read.
 *   - Reward/clawback subscription writes are compare-and-set on the
 *     period end they were computed from, inside the same transaction as
 *     the status CAS — a concurrent payment or sweep rolls the whole
 *     thing back and the next pass recomputes.
 */

const BATCH = 50;

export type ReferralSweepOutcome = {
  ran: true;
  qualified: number;
  flaggedExcluded: number;
  rewarded: number;
  cappedReferrers: number;
  clawedBack: number;
  errors: number;
};

class ConcurrentWrite extends Error {}

type Tx = Prisma.TransactionClient;

/** Apply one subscription extension/clawback inside a transaction, CAS on
 *  the period end read. Throws ConcurrentWrite to roll back and retry. */
async function writeSubscription(
  tx: Tx,
  userId: string,
  write: { tier?: string; status?: string; currentPeriodStart?: Date; currentPeriodEnd: Date },
): Promise<void> {
  const sub = await tx.subscription.findUnique({
    where: { userId },
    select: { currentPeriodEnd: true },
  });
  if (!sub) {
    await tx.subscription.create({
      data: {
        userId,
        tier: write.tier ?? "VIP",
        status: write.status ?? "ACTIVE",
        currentPeriodStart: write.currentPeriodStart ?? new Date(),
        currentPeriodEnd: write.currentPeriodEnd,
      },
    });
    return;
  }
  const written = await tx.subscription.updateMany({
    where: { userId, currentPeriodEnd: sub.currentPeriodEnd },
    data: write,
  });
  if (written.count === 0) throw new ConcurrentWrite();
}

async function snapshot(tx: Tx, userId: string): Promise<SubscriptionSnapshot> {
  return tx.subscription.findUnique({
    where: { userId },
    select: { tier: true, status: true, currentPeriodStart: true, currentPeriodEnd: true },
  });
}

/**
 * PENDING -> QUALIFIED / REJECTED, from the friend's FIRST granted payment.
 * First means first: if that payment was a bank transfer or USDT (manual,
 * admin-approved) the attribution is flagged REJECTED and a later gateway
 * payment does not revive it — the offer is on the first payment only.
 */
async function qualifyPending(outcome: ReferralSweepOutcome, db = prisma): Promise<void> {
  const pending = await db.referralAttribution.findMany({
    where: { kind: "MEMBER", status: "PENDING" },
    orderBy: { createdAt: "asc" },
    take: BATCH,
    select: { id: true, referredUserId: true },
  });
  for (const row of pending) {
    try {
      const first = await db.paymentAttempt.findFirst({
        where: { userId: row.referredUserId, entitlementGrantedAt: { not: null } },
        orderBy: { entitlementGrantedAt: "asc" },
        select: {
          reference: true,
          provider: true,
          tier: true,
          amountKobo: true,
          status: true,
          entitlementGrantedAt: true,
        },
      });
      if (!first) continue; // not paid yet; a comped grant has no row and never qualifies
      const decision = qualifyingPaymentDecision(first);
      if (!decision.qualifies) {
        // NOT_GRANTED cannot happen (the query requires a grant); the rest
        // are final for a first payment, so flag and close the row rather
        // than re-reading it every two minutes forever.
        const flagged = await db.referralAttribution.updateMany({
          where: { id: row.id, status: "PENDING" },
          data: {
            status: "REJECTED",
            rejectionReason: `FIRST_PAYMENT_${decision.reason}`,
            qualifyingPaymentRef: first.reference,
            qualifyingProvider: first.provider,
            qualifyingTier: first.tier,
            qualifyingAmountMinor: first.amountKobo,
          },
        });
        if (flagged.count === 1) outcome.flaggedExcluded++;
        continue;
      }
      const qualifiedAt = first.entitlementGrantedAt!;
      const moved = await db.referralAttribution.updateMany({
        where: { id: row.id, status: "PENDING" },
        data: {
          status: "QUALIFIED",
          qualifyingPaymentRef: first.reference,
          qualifyingProvider: first.provider,
          qualifyingTier: first.tier,
          qualifyingAmountMinor: first.amountKobo,
          qualifiedAt,
          rewardDueAt: new Date(qualifiedAt.getTime() + REWARD_DELAY_MS),
        },
      });
      if (moved.count === 1) outcome.qualified++;
    } catch (error) {
      // Unique qualifyingPaymentRef: this payment already qualifies another
      // attribution. Leave the row for the next pass to flag via the same
      // path once the winner is visible; count it, never block the batch.
      outcome.errors++;
      console.error("[referral] qualification failed", row.id, error);
    }
  }
}

/** QUALIFIED -> REWARDED once the 48-hour hold has passed. */
async function rewardDue(now: Date, outcome: ReferralSweepOutcome, db = prisma): Promise<void> {
  const due = await db.referralAttribution.findMany({
    where: { kind: "MEMBER", status: "QUALIFIED", rewardDueAt: { lte: now } },
    orderBy: { rewardDueAt: "asc" },
    take: BATCH,
    select: { id: true, referrerId: true, referredUserId: true, qualifyingTier: true },
  });
  for (const row of due) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const result = await db.$transaction(async (tx) => {
          const weeksEarned = await tx.referralAttribution.count({
            where: {
              referrerId: row.referrerId,
              status: "REWARDED",
              rewardedAt: { gte: lagosYearStart(now) },
              referrerRewardDays: { gt: 0 },
            },
          });
          const plan = rewardPlan(weeksEarned);
          // Claim the reward first, inside the transaction: a second sweep
          // (or a clawback racing us) finds the status moved and pays nil.
          const claimed = await tx.referralAttribution.updateMany({
            where: { id: row.id, status: "QUALIFIED" },
            data: {
              status: "REWARDED",
              rewardedAt: now,
              referrerRewardDays: plan.referrerDays,
              referredRewardDays: plan.referredDays,
              referrerRewardCapped: plan.referrerCapped,
            },
          });
          if (claimed.count === 0) return "already" as const;

          const referrerWrite = rewardExtension(await snapshot(tx, row.referrerId), plan.referrerDays, "VIP", now);
          if (referrerWrite) await writeSubscription(tx, row.referrerId, referrerWrite);

          const friendTier = row.qualifyingTier === "PREMIUM" ? "PREMIUM" : "VIP";
          const friendWrite = rewardExtension(await snapshot(tx, row.referredUserId), plan.referredDays, friendTier, now);
          if (friendWrite) await writeSubscription(tx, row.referredUserId, friendWrite);
          return plan.referrerCapped ? ("capped" as const) : ("rewarded" as const);
        });
        if (result === "rewarded") outcome.rewarded++;
        else if (result === "capped") {
          outcome.rewarded++;
          outcome.cappedReferrers++;
        }
        break;
      } catch (error) {
        if (error instanceof ConcurrentWrite && attempt < 2) continue;
        outcome.errors++;
        console.error("[referral] reward failed", row.id, error);
        break;
      }
    }
  }
}

/**
 * QUALIFIED/REWARDED -> CLAWED_BACK when the qualifying payment's ledger
 * row reads refunded/reversed (the status the Bachs refund path and
 * Paystack reversals write). Before the reward lands there is nothing to
 * take back; after it, both extensions come off the period ends.
 */
async function clawBackRefunded(now: Date, outcome: ReferralSweepOutcome, db = prisma): Promise<void> {
  const live = await db.referralAttribution.findMany({
    where: {
      kind: "MEMBER",
      status: { in: ["QUALIFIED", "REWARDED"] },
      qualifyingPaymentRef: { not: null },
    },
    orderBy: { createdAt: "asc" },
    take: BATCH,
    select: {
      id: true,
      status: true,
      referrerId: true,
      referredUserId: true,
      qualifyingPaymentRef: true,
      referrerRewardDays: true,
      referredRewardDays: true,
    },
  });
  for (const row of live) {
    try {
      const payment = await db.paymentAttempt.findUnique({
        where: { reference: row.qualifyingPaymentRef! },
        select: { status: true },
      });
      if (!payment || (payment.status !== "refunded" && payment.status !== "reversed")) continue;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const moved = await db.$transaction(async (tx) => {
            const claimed = await tx.referralAttribution.updateMany({
              where: { id: row.id, status: row.status },
              data: { status: "CLAWED_BACK", clawedBackAt: now, rejectionReason: "QUALIFYING_PAYMENT_REFUNDED" },
            });
            if (claimed.count === 0) return false;
            if (row.status === "REWARDED") {
              const referrerWrite = clawbackExtension(await snapshot(tx, row.referrerId), row.referrerRewardDays);
              if (referrerWrite) await writeSubscription(tx, row.referrerId, referrerWrite);
              const friendWrite = clawbackExtension(await snapshot(tx, row.referredUserId), row.referredRewardDays);
              if (friendWrite) await writeSubscription(tx, row.referredUserId, friendWrite);
            }
            return true;
          });
          if (moved) outcome.clawedBack++;
          break;
        } catch (error) {
          if (error instanceof ConcurrentWrite && attempt < 2) continue;
          throw error;
        }
      }
    } catch (error) {
      outcome.errors++;
      console.error("[referral] clawback failed", row.id, error);
    }
  }
}

export async function runReferralSweep(now: Date = new Date(), db = prisma): Promise<ReferralSweepOutcome> {
  const outcome: ReferralSweepOutcome = {
    ran: true,
    qualified: 0,
    flaggedExcluded: 0,
    rewarded: 0,
    cappedReferrers: 0,
    clawedBack: 0,
    errors: 0,
  };
  // Clawback first: a payment refunded inside the 48-hour hold must never
  // be rewarded by the same pass that notices the refund.
  await clawBackRefunded(now, outcome, db);
  await qualifyPending(outcome, db);
  await rewardDue(now, outcome, db);
  return outcome;
}
