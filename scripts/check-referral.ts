import assert from "node:assert";
import {
  clawbackExtension,
  claimRejection,
  lagosYearStart,
  maskEmail,
  newReferralCode,
  normalizeEmailForReferral,
  normalizeReferralCode,
  qualifyingPaymentDecision,
  rewardExtension,
  rewardPlan,
} from "../src/lib/referral";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  void name;
}

// Codes
check("code shape", () => assert.match(newReferralCode(() => 0), /^BG-AAAAAA$/));
check("code normalize", () => assert.equal(normalizeReferralCode(" bg-7k2qx9 "), "BG-7K2QX9"));
check("code rejects confusing chars", () => assert.equal(normalizeReferralCode("BG-7K2QX0"), null));
check("code rejects junk", () => assert.equal(normalizeReferralCode("hello"), null));

// Normalized email (self-referral through one inbox)
check("gmail dots and tags", () =>
  assert.equal(normalizeEmailForReferral("A.B+promo@googlemail.com"), "ab@gmail.com"));
check("other providers untouched", () =>
  assert.equal(normalizeEmailForReferral("A.B+promo@Example.com"), "a.b+promo@example.com"));

// Claim checks
const base = {
  referrerId: "u1",
  referrerEmail: "member@example.com",
  referrerCreatedAt: new Date("2026-01-01T00:00:00Z"),
  referredId: "u2",
  referredEmail: "friend@example.com",
  referredCreatedAt: new Date("2026-12-31T00:00:00Z"),
  hasPriorPayment: false,
  now: new Date("2026-12-31T01:00:00Z"),
};
check("clean claim", () => assert.equal(claimRejection(base), null));
check("self", () => assert.equal(claimRejection({ ...base, referredId: "u1" }), "SELF_REFERRAL"));
check("same inbox", () =>
  assert.equal(
    claimRejection({ ...base, referrerEmail: "a.b@gmail.com", referredEmail: "ab+x@gmail.com" }),
    "SAME_NORMALIZED_EMAIL",
  ));
check("old account", () =>
  assert.equal(claimRejection({ ...base, now: new Date("2027-01-20T00:00:00Z") }), "ACCOUNT_TOO_OLD"));
check("referrer newer", () =>
  assert.equal(
    claimRejection({ ...base, referrerCreatedAt: new Date("2027-01-01T00:00:00Z") }),
    "REFERRER_NOT_OLDER",
  ));
check("prior payment", () => assert.equal(claimRejection({ ...base, hasPriorPayment: true }), "PRIOR_PAYMENT"));

// Qualifying payment: granted gateway VIP/PREMIUM, amount > 0 only
const paid = {
  provider: "BACHS",
  tier: "VIP",
  amountKobo: 1_490_000,
  status: "success",
  entitlementGrantedAt: new Date("2026-12-31T00:00:00Z"),
};
check("gateway qualifies", () => assert.deepEqual(qualifyingPaymentDecision(paid), { qualifies: true }));
check("paystack qualifies", () => assert.equal(qualifyingPaymentDecision({ ...paid, provider: "PAYSTACK" }).qualifies, true));
check("bank excluded", () =>
  assert.deepEqual(qualifyingPaymentDecision({ ...paid, provider: "BANK" }), {
    qualifies: false,
    reason: "EXCLUDED_PROVIDER",
  }));
check("usdt excluded", () => assert.equal(qualifyingPaymentDecision({ ...paid, provider: "USDT" }).qualifies, false));
check("ungranted", () =>
  assert.equal(qualifyingPaymentDecision({ ...paid, entitlementGrantedAt: null }).qualifies, false));
check("free tier", () => assert.equal(qualifyingPaymentDecision({ ...paid, tier: "FREE" }).qualifies, false));
check("zero amount", () => assert.equal(qualifyingPaymentDecision({ ...paid, amountKobo: 0 }).qualifies, false));
check("refunded", () => assert.equal(qualifyingPaymentDecision({ ...paid, status: "refunded" }).qualifies, false));

// Cap: 12 free weeks a year, friend still gets 3
check("under cap", () => assert.deepEqual(rewardPlan(2), { referrerDays: 7, referredDays: 3, referrerCapped: false }));
check("at cap", () => assert.deepEqual(rewardPlan(12), { referrerDays: 0, referredDays: 3, referrerCapped: true }));
check("lagos year start", () =>
  assert.equal(lagosYearStart(new Date("2026-12-31T23:30:00Z")).toISOString(), "2026-12-31T23:00:00.000Z"));

// Extensions stack; free/lapsed referrer gets VIP; comped unbounded untouched
const now = new Date("2026-12-31T00:00:00Z");
const livePremium = {
  tier: "PREMIUM",
  status: "ACTIVE",
  currentPeriodStart: new Date("2026-12-01T00:00:00Z"),
  currentPeriodEnd: new Date("2027-01-28T00:00:00Z"),
};
check("stacks on live period", () => {
  const write = rewardExtension(livePremium, 7, "VIP", now)!;
  assert.equal(write.tier, "PREMIUM");
  assert.equal(write.currentPeriodEnd.toISOString(), "2027-02-04T00:00:00.000Z");
});
check("free referrer gets VIP 7", () => {
  const write = rewardExtension(
    { tier: "FREE", status: "ACTIVE", currentPeriodStart: null, currentPeriodEnd: null },
    7,
    "VIP",
    now,
  )!;
  assert.equal(write.tier, "VIP");
  assert.equal(write.currentPeriodEnd.toISOString(), "2027-01-07T00:00:00.000Z");
});
check("lapsed friend restored to bought tier", () => {
  const write = rewardExtension({ ...livePremium, currentPeriodEnd: new Date("2026-12-01T00:00:00Z") }, 3, "PREMIUM", now)!;
  assert.equal(write.tier, "PREMIUM");
  assert.equal(write.currentPeriodEnd.toISOString(), "2027-01-03T00:00:00.000Z");
});
check("unbounded comp untouched", () =>
  assert.equal(rewardExtension({ ...livePremium, currentPeriodEnd: null }, 7, "VIP", now), null));
check("zero days no write", () => assert.equal(rewardExtension(livePremium, 0, "VIP", now), null));
check("no subscription row", () => assert.equal(rewardExtension(null, 7, "VIP", now)!.tier, "VIP"));

// Clawback takes exactly the rewarded days off the end
check("clawback subtracts", () =>
  assert.equal(clawbackExtension(livePremium, 7)!.currentPeriodEnd.toISOString(), "2027-01-21T00:00:00.000Z"));
check("clawback unbounded no-op", () => assert.equal(clawbackExtension({ ...livePremium, currentPeriodEnd: null }, 7), null));

check("mask email", () => assert.equal(maskEmail("friend@example.com"), "fr***@example.com"));

console.log(`check-referral: ${passed} passed`);
