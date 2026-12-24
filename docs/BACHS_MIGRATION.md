# Bachs payment setup — implemented, not activated

Status: engineering complete in draft PR #259. **Nothing is merged, deployed
or activated.** Bachs checkout defaults OFF and cannot turn on by secret
presence alone. Sandbox qualification and merchant approval are still owner
gates (see Runbook). Do not misrepresent the nature of paid football
analysis subscriptions to the provider; corridors depend on actual approval.

## Baseline (unchanged)
- VIP NGN 14,900; Premium NGN 29,900; 30-day access, no automatic renewal.
  USD 11 / 21 are reference figures and manual USDT price points, NOT an
  approved Bachs card price. Bachs checkouts quote the NGN base amount;
  adaptive pricing may collect another currency, but the session's base
  amount/currency must match the NGN quote exactly or nothing is granted.
- `src/lib/payments/grant.ts` remains the shared exactly-once ledger grant.
- Direct verified bank transfer, USDT, Korapay and Flutterwave are unchanged.

## Provider contract (official docs, verified 2026-12-16)
- Checkout guide: https://docs.bachs.io/guides/checkout/checkout-sessions
- Create session: https://docs.bachs.io/api-reference/payments/create-checkout-session
- Session object: https://docs.bachs.io/api-reference/checkout-sessions/object
- Webhooks: https://docs.bachs.io/guides/webhooks/overview
- Digital products: https://docs.bachs.io/build/use-cases/digital-products
- One-time hosted checkout via raw `pricing` {amount decimal string,
  currency NGN}; exactly one pricing source. `reference` unique per account
  for good. `Idempotency-Key` replays for 24h. Success redirect appends
  `?checkout_id=` and grants nothing by itself.
- `checkout.completed` + `collection.succeeded`, either first, at-least-once;
  check `payment_status` (free checkouts fire completed with
  `no_payment_required`). Signed HMAC-SHA256 over `{timestamp}.{raw_body}`,
  V2 header with repeated `v1=` during rotation; 5xx/408/429 retry.
- Sandbox `https://sandbox-api.bachs.io` (`sk_sandbox_…`), live
  `https://api.bachs.io` (`sk_live_…`), keys environment-scoped. Corridors
  (USD_CARD, NGN_CARD, NGN_BANK_TRANSFER, NGN_OPAY, MOMO_*, CRYPTO) only
  appear when the merchant account is enabled for them; restricting can
  only narrow. We do not restrict, so enabled corridors show as approved.
- Refund amounts are in the settlement currency; `refund.paid` is final.
  Dispute lost returns the disputed amount to the customer.

## What is implemented
1. **Intent-first storage (additive schema).** `PaymentAttempt` gains
   `providerCheckoutId`/`providerPaymentId` (unique, nullable) and
   `providerEnvironment`; new `PaymentEvent` table is the webhook dedupe
   ledger (unique provider+environment+eventId, no raw payload stored).
   The pending intent (reference `bc_<TIER>_p2_<32hex>`, user, tier,
   amount, NGN, environment) is reserved before any external request.
   Schema process is `prisma db push`: additive and backward-compatible,
   old code ignores the new columns/table. **Not applied to production.**
   CI schema-sync will fail until the additive push is run — that is the
   intended guard, and the push must precede/with the code deploy.
2. **Server-only client** (`src/lib/payments/bachs.ts`): scoped env keys,
   sandbox/live host isolation with key-prefix validation, 10s bounded
   timeouts, one idempotent retry with the same key+body, hosted-URL
   allowlist (https `*.bachs.io`), server-side price, customer + metadata
   binding. Browser amounts are never accepted.
3. **Verification.** Return page, webhook and reconcile all re-fetch the
   session from Bachs and check status, payment_status, reference, session
   id, base amount/currency exactness, customer email, metadata user/tier,
   one-time (non-recurring) mode and provider-payment uniqueness against
   the immutable intent. Underpayment, mismatch and duplicates are refused
   and recorded. Grant is exactly once; refunded/reversed rows are never
   resurrected by stale events; stale unpaid states never overwrite success.
4. **Webhook** `/api/payments/bachs/webhook`: raw-body V2/legacy signature
   with 300s replay window, persisted event handling (processed duplicates
   are no-ops, failed deliveries reprocess on retry), 503 for transient
   verification failure so Bachs retries, 400 for forged deliveries.
   `collection.underpaid` flags the intent and grants nothing.
5. **Refund/dispute policy.** Full `refund.paid` (comparable currency) or
   `dispute.lost`: revoke the 30 days that payment bought (period shortened
   by one paid period, later extensions preserved). Partial refund or
   uncomparable settlement currency: retain access, flag `REFUND_REVIEW`
   for admin. Dispute open: flag only. Dispute won: clear flag.
6. **Flags, independently reversible, default OFF.**
   `BACHS_CHECKOUT_ENABLED=on` plus scoped key+webhook secret for
   `BACHS_ENVIRONMENT` (sandbox unless explicitly `live`) shows Bachs.
   `PAYSTACK_NEW_CHECKOUT_DISABLED=on` stops new Paystack checkouts only;
   Paystack verification, webhook and outstanding references keep working.
   Both flags are preserved across deploys by
   `deploy/ops/merge-rollout-env.py` and never promoted by an incoming
   secret. Pricing copy names Bachs only when enabled.
7. **Tests.** `scripts/check-bachs-signature.ts` (13 assertions, now in
   preflight), `scripts/check-bachs.ts` (flags/isolation, verification,
   refund policy, mocked idempotent client), `check-payments.ts` in
   preflight, `scripts/check-bachs-db.ts` PostgreSQL concurrency
   (exactly-once race, provider-id and event uniqueness) in the
   integration tier. `scripts/reconcile-bachs.ts` dry-run/`--apply <ref>`.

## Runbook — owner steps (no keys or OTP in chat, ever)
1. **Merchant approval.** Confirm with Bachs that paid football analysis
   subscriptions are an approved category; confirm enabled corridors
   (local/international card, bank transfer, OPay, mobile money, crypto),
   currencies, adaptive-pricing behaviour and the settlement account.
2. **Sandbox keys.** In the Bachs dashboard (sandbox), Developer Portal →
   API keys: create a scoped key (payments write/read; webhooks read if
   managing endpoints by API). Store it as the GitHub repository secret
   `BACHS_SANDBOX_SECRET_KEY` (Settings → Secrets and variables → Actions);
   the deploy workflow injects it into the VPS `app.env`, like
   `ANTHROPIC_API_KEY`. Do not paste it into the VPS `app.env` directly —
   deploys rewrite that file from `PROD_ENV_FILE` and only rollout flags
   are preserved from the host. Never commit it.
3. **Sandbox webhook.** Developer Portal → Webhooks → Add destination:
   `https://<staging-or-production-domain>/api/payments/bachs/webhook`,
   subscribe `checkout.completed`, `collection.succeeded`,
   `checkout.expired`, `collection.failed`, `collection.underpaid`,
   `refund.created`, `refund.paid`, `refund.failed`, `dispute.created`,
   `dispute.updated`, `dispute.won`, `dispute.lost`. Copy the signing
   secret into the GitHub repository secret
   `BACHS_SANDBOX_WEBHOOK_SECRET` (same injection path as step 2).
4. **Schema.** Run the additive `prisma db push` (db-push workflow) before
   deploying this code; verify schema-sync green afterwards.
5. **Sandbox qualification.** Deploy with `BACHS_ENVIRONMENT=sandbox`,
   `BACHS_CHECKOUT_ENABLED=on` on the VPS (flags are preserved across
   deploys; set them on the host, not in the incoming secret). Buy VIP and
   Premium with test cards; verify: grant once, return-page and webhook
   race, closed-tab webhook grant, declined card grants nothing, expired
   checkout, underpaid transfer/crypto if enabled, refund revocation,
   duplicate event delivery. Record evidence without secrets. Confirm the
   collected-vs-base amount semantics for any non-NGN collection before
   relying on it — the code checks the NGN base total exactly.
6. **Live keys + webhook.** Repeat steps 2–3 in production mode:
   `BACHS_LIVE_SECRET_KEY`, `BACHS_LIVE_WEBHOOK_SECRET`, production webhook
   endpoint with the same events. Sandbox and live share nothing.
7. **Cutover.** Set `BACHS_ENVIRONMENT=live`, `BACHS_CHECKOUT_ENABLED=on`;
   run one authorised live smoke purchase and refund it. Only then, if
   desired, set `PAYSTACK_NEW_CHECKOUT_DISABLED=on`. Watch
   `/admin/payments` and webhook deliveries.
8. **Rollback.** Set `BACHS_CHECKOUT_ENABLED=off` (Bachs disappears;
   in-flight Bachs webhooks still verify and grant) and/or
   `PAYSTACK_NEW_CHECKOUT_DISABLED=off` (Paystack checkouts return).
   No data rollback is needed: new columns/table are additive and ignored
   by older code.

## Remaining gates
Merchant approval + enabled corridors; sandbox qualification evidence;
additive schema push; live keys/webhook as GitHub secrets; live smoke
authorisation; merge and deploy approval. Until then Bachs stays off.

## Bachs Elements (embedded checkout)

`BACHS_ELEMENTS=on` (plus `BACHS_CHECKOUT_ENABLED=on`) mounts the Bachs
Payment Element on `/pricing` instead of redirecting to hosted checkout:
card, bank transfer, OPay, mobile money and crypto in one widget, brand
appearance (night theme, `#00c853` primary, `#111820` background), our Pay
button. Default off; flipping off restores the hosted redirect instantly
(the hosted button also remains as an in-panel fallback, and Paystack /
manual methods are untouched). The flag is preserved across deploys via
`deploy/ops/merge-rollout-env.py`, default off, never promoted by the
incoming secret.

Server contract is unchanged: the session is created server-side with the
`PLAN_PRICING` amount (VIP ₦14,900 / Premium ₦29,900), the immutable
pending intent is reserved first, and only the session `client_secret`
reaches the browser. `ui_mode: "embedded"` is the only request difference.
Granting still happens only via the signed webhook / verify re-fetch
exactly once — never from `confirmPayment` or the 3DS `redirect_status`.
Script host follows `BACHS_ENVIRONMENT` (sandbox/live); never load the old
`/bachs.js` overlay on the same page.

Before enabling live: qualify in sandbox end to end (card + PIN/OTP,
bank transfer, mobile money, decline, cancel, tab-close webhook grant,
3DS return), confirm no CSP blocks `checkout.bachs.io` script/frames,
then enable on the VPS and watch the first real payments in
`/admin/payments`.
