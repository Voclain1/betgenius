/**
 * PostgreSQL concurrency proof for Bachs grants: callback + webhook +
 * reconcile racing on one reference grant exactly one 30-day period, the
 * provider payment id cannot attach to a second intent, and a webhook
 * event id is recorded once. Disposable integration database only.
 */
export {};

import { assertIntegrationDatabase } from "./lib/dbSafety";

async function main() {
  await assertIntegrationDatabase();
  const { prisma } = await import("../src/lib/prisma");
  const { grantPayment } = await import("../src/lib/payments/grant");
  const { PAID_PERIOD_MS } = await import("../src/lib/paystack/entitlement");
  const stamp = Date.now().toString(36);
  const email = `bachs-check-${stamp}@example.invalid`;
  const reference = `bc_VIP_p2_${"a".repeat(31)}${stamp.slice(-1)}`.slice(0, 42);
  let userId = "";
  try {
    const user = await prisma.user.create({ data: { email, name: "Bachs check" }, select: { id: true } });
    userId = user.id;
    const now = new Date();
    const input = {
      reference, provider: "BACHS" as const, userId, tier: "VIP" as const,
      amountMinor: 1_490_000, currency: "NGN" as const, channel: "NGN_CARD",
      occurredAt: now, source: "WEBHOOK",
      providerCheckoutId: `chk_check_${stamp}`, providerPaymentId: `chr_check_${stamp}`,
      providerEnvironment: "sandbox",
    };
    const results = await Promise.all([
      grantPayment(input, prisma, now),
      grantPayment({ ...input, source: "CALLBACK" }, prisma, now),
      grantPayment({ ...input, source: "RECONCILE" }, prisma, now),
    ]);
    const granted = results.filter((r) => r.outcome === "GRANTED").length;
    if (granted !== 1) throw new Error(`expected exactly one grant, got ${granted}`);
    const sub = await prisma.subscription.findUnique({ where: { userId }, select: { currentPeriodEnd: true } });
    if (!sub?.currentPeriodEnd || sub.currentPeriodEnd.getTime() !== now.getTime() + PAID_PERIOD_MS) {
      throw new Error("period end is not exactly one paid period");
    }
    // Same provider payment under a second reference must not grant again.
    let duplicateRejected = false;
    try {
      await grantPayment({ ...input, reference: `bc_VIP_p2_${"b".repeat(32)}` }, prisma, now);
    } catch {
      duplicateRejected = true;
    }
    if (!duplicateRejected) throw new Error("duplicate provider payment id was not rejected");
    // Event ledger uniqueness.
    const event = {
      provider: "BACHS", environment: "sandbox", eventId: `evt_check_${stamp}`,
      type: "collection.succeeded", reference, status: "PROCESSED",
    };
    await prisma.paymentEvent.create({ data: event });
    let eventDuplicateRejected = false;
    try {
      await prisma.paymentEvent.create({ data: event });
    } catch (error) {
      eventDuplicateRejected = (error as { code?: string })?.code === "P2002";
    }
    if (!eventDuplicateRejected) throw new Error("duplicate webhook event id was not rejected");
    console.log("Bachs DB checks passed: exactly-once grant under race, provider payment uniqueness, event deduplication.");
  } finally {
    await prisma.paymentEvent.deleteMany({ where: { reference } }).catch(() => null);
    await prisma.paymentAttempt.deleteMany({ where: { reference: { startsWith: "bc_VIP_p2_" }, userId } }).catch(() => null);
    if (userId) {
      await prisma.subscription.deleteMany({ where: { userId } }).catch(() => null);
      await prisma.user.deleteMany({ where: { id: userId } }).catch(() => null);
    }
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
