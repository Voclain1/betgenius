/**
 * Real disposable-Postgres regression: a pre-change manual bank/USDT request
 * MUST keep its original quote, while a newly opened request uses the current
 * tier price. No bank account is configured or actual payment initiated.
 */
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { openManualPayment } from "../src/lib/payments/manual";
import { PLAN_PRICING } from "../src/lib/pricing";

async function main() {
  if (process.env.BETGENIUS_DISPOSABLE_PG !== "yes" ||
      !process.env.DATABASE_URL?.includes("127.0.0.1:5432/betgenius_paid_ci"))
    throw new Error("Refusing manual quote test outside disposable CI PostgreSQL");

  const user = await prisma.user.create({
    data: { email: "price-ci-" + Date.now() + "@example.invalid", role: "USER" },
  });
  try {
    const legacyBank = await prisma.manualPayment.create({
      data: { code: "BG-" + "A".repeat(6), userId: user.id,
        tier: "VIP", method: "BANK", amountNgn: 20_000 },
    });
    const newBankId = await openManualPayment(user.id, "VIP", "BANK");
    assert.notEqual(newBankId, legacyBank.id, "must not reuse an old, higher-price bank request");
    const newBank = await prisma.manualPayment.findUniqueOrThrow({ where: { id: newBankId } });
    assert.equal(newBank.amountNgn, PLAN_PRICING.VIP.ngn);
    assert.equal(newBank.amountUsdCents, null);
    assert.equal(await openManualPayment(user.id, "VIP", "BANK"), newBankId,
      "same-price outstanding bank request can be reused");
    assert.equal((await prisma.manualPayment.findUniqueOrThrow({ where: { id: legacyBank.id } })).amountNgn, 20_000,
      "previous bank transfer instructions stay valid");

    const legacyUsdt = await prisma.manualPayment.create({
      data: { code: "BG-" + "B".repeat(6), userId: user.id,
        tier: "PREMIUM", method: "USDT", amountNgn: 50_000, amountUsdCents: 3_500 },
    });
    const newUsdtId = await openManualPayment(user.id, "PREMIUM", "USDT");
    assert.notEqual(newUsdtId, legacyUsdt.id);
    const newUsdt = await prisma.manualPayment.findUniqueOrThrow({ where: { id: newUsdtId } });
    assert.equal(newUsdt.amountNgn, PLAN_PRICING.PREMIUM.ngn);
    assert.equal(newUsdt.amountUsdCents, Math.round(PLAN_PRICING.PREMIUM.usd * 100));
    assert.equal(await openManualPayment(user.id, "PREMIUM", "USDT"), newUsdtId);
    const oldUsdt = await prisma.manualPayment.findUniqueOrThrow({ where: { id: legacyUsdt.id } });
    assert.equal(oldUsdt.amountUsdCents, 3_500, "legacy USDT quote not rewritten");
    assert.equal(oldUsdt.amountNgn, 50_000);
    console.log("PASS: new manual bank/USDT quotes, legacy amount preservation, current-price request reuse");
  } finally {
    await prisma.manualPayment.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
