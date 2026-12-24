/** Offline checks for the Bachs integration. No network, no database. */
import assert from "node:assert/strict";

process.env.NEXTAUTH_SECRET ||= "check-bachs";

async function main() {
  const { bachsConfig, bachsElementsEnabled, enabledMethods } = await import("../src/lib/payments/methods");
  const {
    bachsElementsScriptUrl, bachsMismatches, bachsRequest, bachsSessionBody,
    decimalToMinor, newBachsReference,
    refundDecision, tierFromBachsReference, validCheckoutUrl, BachsError,
  } = await import("../src/lib/payments/bachs");
  const { PLAN_PRICING } = await import("../src/lib/pricing");
  const { attemptOrigin } = await import("../src/lib/paystack/attemptDiagnosis");
  const { paymentProviderName } = await import("../src/lib/checkoutAnalytics");

  // --- Flags/config: default OFF, sandbox default, key-prefix isolation.
  const sandbox = { BACHS_SANDBOX_SECRET_KEY: "sk_sandbox_x", BACHS_SANDBOX_WEBHOOK_SECRET: "whsec_x" };
  assert.equal(bachsConfig({})?.checkoutEnabled, undefined, "unconfigured is null, not enabled");
  assert.equal(bachsConfig(sandbox)?.environment, "sandbox");
  assert.equal(bachsConfig(sandbox)?.checkoutEnabled, false, "secret presence alone never enables Bachs");
  assert.deepEqual(enabledMethods(sandbox), [], "Bachs hidden until the flag is on");
  assert.deepEqual(enabledMethods({ ...sandbox, BACHS_CHECKOUT_ENABLED: "on" }), ["BACHS"]);
  assert.equal(bachsConfig({ ...sandbox, BACHS_ENVIRONMENT: "live" }), null, "sandbox key cannot serve live");
  assert.equal(
    bachsConfig({ BACHS_ENVIRONMENT: "live", BACHS_LIVE_SECRET_KEY: "sk_sandbox_x", BACHS_LIVE_WEBHOOK_SECRET: "w" }),
    null,
    "key prefix must match environment",
  );
  assert.equal(
    bachsConfig({ BACHS_ENVIRONMENT: "live", BACHS_LIVE_SECRET_KEY: "sk_live_x", BACHS_LIVE_WEBHOOK_SECRET: "w", BACHS_CHECKOUT_ENABLED: "on" })?.environment,
    "live",
  );
  assert.equal(bachsConfig({ BACHS_SANDBOX_SECRET_KEY: "sk_sandbox_x" }), null, "no webhook secret, no Bachs");
  // Paystack kill switch: new checkouts only, independently reversible.
  assert.deepEqual(enabledMethods({ PAYSTACK_SECRET_KEY: "x" }), ["PAYSTACK"]);
  assert.deepEqual(enabledMethods({ PAYSTACK_SECRET_KEY: "x", PAYSTACK_NEW_CHECKOUT_DISABLED: "on" }), []);
  assert.deepEqual(
    enabledMethods({ PAYSTACK_SECRET_KEY: "x", PAYSTACK_NEW_CHECKOUT_DISABLED: "on", ...sandbox, BACHS_CHECKOUT_ENABLED: "on" }),
    ["BACHS"],
    "cutover: Bachs on, Paystack new checkouts off",
  );

  // --- Elements flag: default off, needs hosted Bachs on, instant rollback.
  assert.equal(bachsElementsEnabled({}), false);
  assert.equal(bachsElementsEnabled({ ...sandbox, BACHS_ELEMENTS: "on" }), false, "Elements alone never enables checkout");
  assert.equal(bachsElementsEnabled({ ...sandbox, BACHS_CHECKOUT_ENABLED: "on", BACHS_ELEMENTS: "on" }), true);
  assert.equal(bachsElementsEnabled({ ...sandbox, BACHS_CHECKOUT_ENABLED: "on" }), false, "hosted stays default");
  assert.equal(bachsElementsScriptUrl("live"), "https://checkout.bachs.io/v1/bachs.js");
  assert.equal(bachsElementsScriptUrl("sandbox"), "https://sandbox-checkout.bachs.io/v1/bachs.js");

  // --- Session body: server pricing identical hosted vs embedded.
  for (const [tier, ngn] of [["VIP", 14900], ["PREMIUM", 29900]] as const) {
    const base = { tier, email: "a@x.com", userId: "u1", reference: `bc_${tier}_p2_${"0".repeat(32)}`, site: "https://www.betgenius.ng" };
    const hosted: any = bachsSessionBody({ ...base, uiMode: "hosted" });
    const embedded: any = bachsSessionBody({ ...base, uiMode: "embedded" });
    assert.equal(hosted.pricing.amount, `${ngn}.00`);
    assert.equal(hosted.pricing.currency, "NGN");
    assert.equal(hosted.ui_mode, undefined);
    assert.equal(embedded.ui_mode, "embedded");
    assert.deepEqual(embedded.pricing, hosted.pricing, "embedded never changes the price");
    assert.equal(embedded.customer_bears_fee, false);
    assert.equal(embedded.metadata.uiMode, "embedded");
    assert.match(embedded.success_url, /dashboard\?paid=1&provider=bachs&reference=/);
    const withProduct: any = bachsSessionBody({ ...base, uiMode: "embedded", productId: "prod_x" });
    assert.equal(withProduct.product_cart[0].pricing.amount, `${ngn}.00`, "catalog product cannot override server price");
    assert.equal(withProduct.pricing, undefined, "exactly one pricing source");
  }

  // --- References / amounts / URLs.
  const ref = newBachsReference("PREMIUM");
  assert.match(ref, /^bc_PREMIUM_p2_[0-9a-f]{32}$/);
  assert.equal(tierFromBachsReference(ref), "PREMIUM");
  assert.equal(attemptOrigin(ref, "u1"), "CHECKOUT");
  assert.equal(paymentProviderName("bachs"), "Bachs");
  assert.equal(decimalToMinor("14900.00"), 1_490_000);
  assert.equal(decimalToMinor("14900"), 1_490_000);
  assert.equal(decimalToMinor("0.01"), 1);
  assert.equal(decimalToMinor("14900.001"), null);
  assert.equal(decimalToMinor("-5"), null);
  assert.equal(decimalToMinor("abc"), null);
  assert.equal(validCheckoutUrl("https://checkout.bachs.io/c/abc"), true);
  assert.equal(validCheckoutUrl("https://bachs.io.evil.example/c/abc"), false);
  assert.equal(validCheckoutUrl("http://checkout.bachs.io/c/abc"), false);
  assert.equal(validCheckoutUrl("https://evil.example/?next=checkout.bachs.io"), false);

  // --- Session verification against the immutable intent.
  const intent = {
    reference: ref, userId: "u1", email: "a@x.com", tier: "PREMIUM" as const,
    amountKobo: PLAN_PRICING.PREMIUM.ngn * 100, environment: "sandbox" as const,
    providerCheckoutId: "chk_1",
  };
  const good = {
    checkout_id: "chk_1", status: "completed", payment_status: "succeeded",
    amount: "29900.00", currency: "NGN", reference: ref, recurring: null,
    customer_details: { email: "A@x.com" }, metadata: { userId: "u1", tier: "PREMIUM" },
  };
  assert.deepEqual(bachsMismatches(good, intent), []);
  assert.deepEqual(bachsMismatches({ ...good, amount: "14900.00" }, intent), ["AMOUNT_MISMATCH"], "VIP price cannot buy Premium; underpayment rejected");
  assert.deepEqual(bachsMismatches({ ...good, currency: "USD", amount: "21.00" }, intent), ["CURRENCY_MISMATCH", "AMOUNT_MISMATCH"], "USD reference figure is not a checkout price");
  assert.deepEqual(bachsMismatches({ ...good, status: "open", payment_status: "processing" }, intent), ["NOT_COMPLETED", "NOT_PAID"]);
  assert.deepEqual(bachsMismatches({ ...good, payment_status: "no_payment_required", amount: "0" }, intent), ["NOT_PAID", "AMOUNT_MISMATCH"], "free checkout grants nothing");
  assert.deepEqual(bachsMismatches({ ...good, reference: newBachsReference("PREMIUM") }, intent), ["REFERENCE_MISMATCH"]);
  assert.deepEqual(bachsMismatches({ ...good, checkout_id: "chk_other" }, intent), ["SESSION_MISMATCH"]);
  assert.deepEqual(bachsMismatches({ ...good, customer_details: { email: "b@x.com" } }, intent), ["CUSTOMER_MISMATCH"]);
  assert.deepEqual(bachsMismatches({ ...good, metadata: { userId: "u2", tier: "PREMIUM" } }, intent), ["USER_MISMATCH"]);
  assert.deepEqual(bachsMismatches({ ...good, metadata: { userId: "u1", tier: "VIP" } }, intent), ["TIER_MISMATCH"]);
  assert.deepEqual(bachsMismatches({ ...good, recurring: { interval: "month" } }, intent), ["RECURRING_NOT_ALLOWED"], "one-time only, no auto-renewal");
  assert.deepEqual(
    bachsMismatches({ ...good, billing_currency: "GBP" } as any, intent),
    [],
    "adaptive pricing may collect another currency; the NGN base total is authoritative",
  );

  // --- Refund policy.
  assert.equal(refundDecision({ refundedMinor: 2_990_000, quotedMinor: 2_990_000, currencyMatchesQuote: true }), "REVOKE");
  assert.equal(refundDecision({ refundedMinor: 1_000_000, quotedMinor: 2_990_000, currencyMatchesQuote: true }), "REVIEW", "partial refund retains + flags");
  assert.equal(refundDecision({ refundedMinor: 2_990_000, quotedMinor: 2_990_000, currencyMatchesQuote: false }), "REVIEW", "uncomparable currency never guesses");
  assert.equal(refundDecision({ refundedMinor: null, quotedMinor: 2_990_000, currencyMatchesQuote: true }), "REVIEW");

  // --- Client: host isolation, idempotency retry, bounded errors.
  const calls: { url: string; headers: any; body?: string }[] = [];
  let failures = 1;
  const flaky = (async (url: string, init: any) => {
    calls.push({ url, headers: init.headers, body: init.body });
    if (failures-- > 0) throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
    return new Response(JSON.stringify({ checkout_id: "chk_1" }), { status: 201 });
  }) as typeof fetch;
  const created = await bachsRequest(
    { environment: "sandbox", apiKey: "sk_sandbox_x" },
    "/checkout-sessions",
    { method: "POST", idempotencyKey: ref, body: { reference: ref } },
    flaky,
  );
  assert.equal(created.checkout_id, "chk_1");
  assert.equal(calls.length, 2, "ambiguous POST retried once");
  assert.ok(calls.every((c) => c.url.startsWith("https://sandbox-api.bachs.io/v1/")), "sandbox host isolation");
  assert.ok(calls.every((c) => c.headers["Idempotency-Key"] === ref), "same deterministic idempotency key on retry");
  assert.ok(calls.every((c) => c.body === calls[0].body), "same body on retry");

  const refused = (async () =>
    new Response(JSON.stringify({ message: "reference already used" }), { status: 409 })) as typeof fetch;
  await assert.rejects(
    bachsRequest({ environment: "live", apiKey: "sk_live_x" }, "/checkout-sessions", { method: "POST", idempotencyKey: ref, body: {} }, refused),
    (e: any) => e instanceof BachsError && e.status === 409 && e.ambiguous === false,
    "definitive refusal is not ambiguous and not retried blindly",
  );

  console.log("Bachs checks passed: Elements flag/body, flags/config isolation, references, amount/URL rules, session verification, refund policy, idempotent bounded client.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
