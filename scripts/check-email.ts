/** Offline checks for subscriber email: tokens, rendering, and who gets what. No network or database. */
import assert from "node:assert/strict";

process.env.NEXTAUTH_SECRET ||= "check-email-secret";

async function main() {
  const { unsubscribeToken, readUnsubscribeToken } = await import("../src/lib/mail/unsubscribe");
  const t = await import("../src/lib/mail/templates");
  const { problemsToEmail, problemFor, inDailyPicksWindow, isOurCheckoutReference, PROBLEM_DELAY_MS } = await import("../src/lib/mail/rules");
  const { retryDelayMs } = await import("../src/lib/mail/outbox");
  const { parseEmailList, DIRECT_MAX } = await import("../src/lib/mail/campaigns");

  // --- Unsubscribe tokens: round-trip, and nothing else verifies.
  const token = unsubscribeToken("user_1", "dailyPicks");
  assert.deepEqual(readUnsubscribeToken(token), { userId: "user_1", kind: "dailyPicks" });
  const [payload, sig] = token.split(".");
  const forged = `${Buffer.from("user_2:dailyPicks").toString("base64url")}.${sig}`;
  assert.equal(readUnsubscribeToken(forged), null, "another user's id with this signature must not verify");
  assert.equal(readUnsubscribeToken(`${payload}.${sig.slice(0, -1)}x`), null, "a tampered signature must not verify");
  assert.equal(readUnsubscribeToken(`${Buffer.from("user_1:everything").toString("base64url")}.${sig}`), null);
  assert.equal(readUnsubscribeToken(""), null);
  assert.equal(readUnsubscribeToken("junk"), null);

  // --- Announcements are plain text: nothing typed into them becomes markup.
  const evil = t.announcementEmail({ subject: "Hi <b>", body: "<script>alert(1)</script>\n\nSecond <a href=x>", unsubscribeUrl: "https://x/u?t=1" });
  assert.doesNotMatch(evil.html, /<script>|<a href=x>|<b>/);
  assert.match(evil.html, /&lt;script&gt;/);
  assert.match(evil.html, /Unsubscribe/);
  assert.equal(evil.subject, "Hi <b>", "subject is a header, not HTML");
  assert.equal((t.paragraphsHtml("one\n\ntwo\nthree").match(/<p /g) ?? []).length, 2);
  assert.match(t.paragraphsHtml("two\nthree"), /two<br>three/);

  // --- Account emails carry no unsubscribe link; optional ones do.
  const receipt = t.receiptEmail({ tier: "VIP", amountNgn: 20000, reference: "bg_VIP_x", paidAt: new Date("2026-10-10T10:00:00Z"), accessUntil: new Date("2026-11-09T10:00:00Z") });
  assert.match(receipt.text, /₦20,000/);
  assert.match(receipt.text, /9 November 2026/);
  assert.match(receipt.text, /bg_VIP_x/);
  assert.doesNotMatch(receipt.html, /Unsubscribe/);
  const picks = t.dailyPicksEmail({
    tier: "VIP",
    dateLabel: "Sat 10 Oct",
    feedHref: "https://x/predictions/vip",
    unsubscribeUrl: "https://x/email/unsubscribe?t=abc",
    picks: [{ home: "Arsenal", away: "Chelsea", league: "Premier League", kickoff: new Date("2026-10-10T14:00:00Z"), market: "Match winner", pick: "Arsenal", odds: 1.85, href: "https://x/m" }],
  });
  assert.match(picks.subject, /1 match$/);
  assert.match(picks.text, /15:00/, "kickoff shown in Lagos time (UTC+1)");
  assert.match(picks.text, /@ 1\.85/);
  assert.match(picks.html, /Unsubscribe/);

  // --- Premium daily email carries VIP section too; VIP email does not.
  const line = (tier: "VIP" | "PREMIUM", home: string) => ({ tier, fixtureKey: home, home, away: "Away FC", league: "League", kickoff: new Date("2026-10-10T14:00:00Z"), market: "Match winner", pick: home, odds: null, href: "https://x/m" });
  const premiumMail = t.dailyPicksEmail({
    tier: "PREMIUM", dateLabel: "Sat 10 Oct", feedHref: "https://x/predictions/premium", unsubscribeUrl: "https://x/u",
    picks: [line("PREMIUM", "Premium FC"), line("VIP", "Vip FC"), line("VIP", "Second Vip FC")],
  });
  assert.match(premiumMail.subject, /Premium \+ VIP picks — 3 matches \(1 Premium, 2 VIP\)/);
  assert.match(premiumMail.html, /Premium picks \(1\)/);
  assert.match(premiumMail.html, /VIP picks \(2\)/);
  assert.ok(premiumMail.text.indexOf("Premium picks (1)") < premiumMail.text.indexOf("VIP picks (2)"), "Premium section first");
  assert.doesNotMatch(picks.html, /Premium picks/, "VIP email has no Premium section");

  for (const problem of ["ABANDONED", "ISSUER_DECLINE", "INSUFFICIENT_FUNDS", "FRAUD_BLOCK", "GATEWAY_FAILURE", "TIMED_OUT", "UNKNOWN_FAILURE"] as const) {
    const e = t.paymentProblemEmail({ tier: "VIP", problem, reference: "bg_VIP_ref" });
    assert.match(e.text, /bg_VIP_ref/);
    assert.match(e.text, /\/pricing/);
  }

  // Replies are only invited when a support inbox exists to receive them.
  delete process.env.NEXT_PUBLIC_CONTACT_EMAIL;
  assert.match(t.paymentProblemEmail({ tier: "VIP", problem: "FRAUD_BLOCK", reference: "r" }).text, /contact us at .*\/contact/);
  assert.doesNotMatch(t.paymentProblemEmail({ tier: "VIP", problem: "FRAUD_BLOCK", reference: "r" }).text, /reply to this email/);
  process.env.NEXT_PUBLIC_CONTACT_EMAIL = "help@example.com";
  assert.match(t.paymentProblemEmail({ tier: "VIP", problem: "FRAUD_BLOCK", reference: "r" }).text, /reply to this email/);
  delete process.env.NEXT_PUBLIC_CONTACT_EMAIL;

  // --- Payment problems: who gets one.
  const now = new Date("2026-10-10T12:00:00Z");
  const ref = (n: number) => `bg_VIP_${String(n).padStart(32, "0")}`;
  const ago = (min: number) => new Date(now.getTime() - min * 60_000);
  const attempt = (n: number, userId: string | null, category: string, minAgo: number, tier = "VIP") => ({ reference: ref(n), userId, tier, category, occurredAt: ago(minAgo) });
  const chosen = problemsToEmail(
    [
      attempt(1, "a", "ISSUER_DECLINE", 120), // older problem for a…
      attempt(2, "a", "FRAUD_BLOCK", 60), //  …this newer one is the one that counts
      attempt(3, "b", "ABANDONED", 10), // too recent: they may still be paying
      attempt(4, "c", "ISSUER_DECLINE", 90), // c paid afterwards
      attempt(5, null, "ISSUER_DECLINE", 90), // no user
      attempt(6, "d", "PENDING", 90), // not a problem
      { reference: "T123456", userId: "e", tier: "VIP", category: "ISSUER_DECLINE", occurredAt: ago(90) }, // not our checkout
    ],
    [{ userId: "c", occurredAt: ago(80) }],
    now,
  );
  assert.deepEqual(chosen.map((c) => [c.userId, c.reference]), [["a", ref(2)]]);
  assert.ok(PROBLEM_DELAY_MS >= 30 * 60_000, "wait long enough for a retry before emailing");

  // Every processor's reference shape counts as our checkout — Bachs (bc_) is
  // the main processor, and p3_ duration references are what checkouts mint
  // now. A shape missing here silently loses its recovery email and admin
  // alert, so each prefix, price version and duration is asserted, along with
  // the near-misses that must stay excluded.
  const hex = "0123456789abcdef".repeat(2);
  for (const reference of [
    `bg_VIP_${hex}`, // legacy Paystack, no price version
    `bg_PREMIUM_p2_${hex}`,
    `bg_VIP_p3_14d_${hex}`,
    `bc_VIP_p2_${hex}`,
    `bc_PREMIUM_p3_30d_${hex}`,
    `bc_VIP_p3_6mo_${hex}`,
    `bc_PREMIUM_p3_1yr_${hex}`,
    `fw_VIP_p3_14d_${hex}`,
    `kp_PREMIUM_p3_30d_${hex}`,
  ]) {
    assert.equal(isOurCheckoutReference(reference), true, `${reference} is our checkout`);
  }
  for (const reference of [
    "T123456", // Paystack-minted, not ours
    `bc_VIP_p3_7d_${hex}`, // a duration we never sold
    `bc_VIP_p4_30d_${hex}`, // a price version we never minted
    `xx_VIP_p3_30d_${hex}`, // a processor prefix we never mint
    "manual_BG-ABC123", // admin-approved transfer, not a checkout
    `bc_VIP_p3_30d_${hex.slice(0, 31)}`, // short random half
    `bc_vip_p3_30d_${hex}`, // tier is minted uppercase
    `bc_VIP_p3_30d_${hex.toUpperCase()}`, // random half is minted lowercase hex
  ]) {
    assert.equal(isOurCheckoutReference(reference), false, `${reference} is not our checkout`);
  }

  // And through problemsToEmail itself: a Bachs abandonment and a current
  // duration Paystack decline both earn the email; a manual transfer does not.
  const problem = (reference: string, userId: string, tier = "VIP") => ({ reference, userId, tier, category: "ABANDONED", occurredAt: ago(90) });
  const recovered = problemsToEmail(
    [
      problem(`bc_VIP_p3_14d_${hex}`, "bachs-abandoner"),
      problem(`bg_PREMIUM_p3_30d_${hex}`, "paystack-duration", "PREMIUM"),
      problem(`fw_VIP_p2_${hex}`, "flutterwave"),
      problem("manual_BG-ABC123", "manual-transfer"),
    ],
    [],
    now,
  );
  assert.deepEqual(
    recovered.map((c) => c.userId).sort(),
    ["bachs-abandoner", "flutterwave", "paystack-duration"],
  );

  // An expired order (the real 10 Oct 2026 OPay case) is not a provider fault.
  assert.equal(problemFor({ category: "GATEWAY_FAILURE", gatewayResponse: "The order was closed due to timeout" }), "TIMED_OUT");
  assert.equal(problemFor({ category: "GATEWAY_FAILURE", gatewayResponse: "Transaction timed out" }), "TIMED_OUT");
  assert.equal(problemFor({ category: "GATEWAY_FAILURE", gatewayResponse: "System malfunction" }), "GATEWAY_FAILURE");
  assert.equal(problemFor({ category: "ISSUER_DECLINE", gatewayResponse: "Declined" }), "ISSUER_DECLINE");
  assert.doesNotMatch(t.paymentProblemEmail({ tier: "VIP", problem: "TIMED_OUT", reference: "r" }).text, /temporary problem/);

  // --- Daily picks window, Lagos time (UTC+1).
  assert.equal(inDailyPicksWindow(new Date("2026-10-10T07:59:00Z")), false, "08:59 Lagos");
  assert.equal(inDailyPicksWindow(new Date("2026-10-10T08:00:00Z")), true, "09:00 Lagos");
  assert.equal(inDailyPicksWindow(new Date("2026-10-10T18:59:00Z")), true, "19:59 Lagos");
  assert.equal(inDailyPicksWindow(new Date("2026-10-10T19:00:00Z")), false, "20:00 Lagos");

  // Pasted addresses for a direct message: any separator, de-duplicated, lower-cased.
  assert.deepEqual(parseEmailList(" A@x.com, b@y.com;\nA@X.com  c@z.com\n"), ["a@x.com", "b@y.com", "c@z.com"]);
  assert.deepEqual(parseEmailList("   "), []);
  assert.ok(DIRECT_MAX <= 20, "a direct message is correspondence, not a broadcast");
  // A direct message carries no unsubscribe link.
  assert.doesNotMatch(t.announcementEmail({ subject: "About your payment", body: "Hi", unsubscribeUrl: null }).html, /Unsubscribe/);

  assert.deepEqual([1, 2, 3, 4].map(retryDelayMs), [2, 4, 8, 16].map((m) => m * 60_000));

  console.log("Email checks passed: unsubscribe tokens, escaping, account vs optional emails, payment-problem rules, picks window, retries.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
