# Bachs payment migration — draft, not release-ready

## Confirmed baseline (master audit, 2026-12-13)
- VIP NGN 14,900; Premium NGN 29,900; 30-day access, no automatic renewal. USD 11 / 21 are reference figures and existing manual USDT price points, not automatically an approved new card price.
- `src/lib/payments/methods.ts` controls checkout visibility; Paystack is currently enabled by secret presence.
- `src/lib/payments/grant.ts` provides a shared transactional exactly-once non-Paystack entitlement grant. Preserve this behavior and all existing historical rows, receipts and pending references.
- Direct verified business-bank transfer remains independent.
- Production uses VPS private environment configuration. No secrets in the repository.

## Provider contract
- Official API: https://docs.bachs.io/api-reference/overview
- Checkout creation: https://docs.bachs.io/api-reference/payments/create-checkout-session
- Checkout retrieval: https://docs.bachs.io/api-reference/checkout-sessions/get-checkout-session
- Webhooks: https://docs.bachs.io/guides/webhooks/overview
- Use one-time hosted checkout (existing 30-day access); no automatic renewal without explicit product approval. NGN base quote retained. Verify supported foreign-currency conversion and crypto behavior in sandbox, including authoritative base amount vs collected currency and fees.
- Bachs payment corridors depend on actual merchant approval; do not misrepresent the nature of paid football analysis subscriptions.
- Verify raw-body V2 signature, replay window and rotating signatures; legacy signature supported. A valid signature and checkout redirect are not proof of payment.

## Remaining engineering in this same draft PR
1. Inspect every provider-aware schema, API, checkout surface, analytics, admin, email, reconciliation and deploy configuration. Use additive storage for provider checkout ID and immutable amount/currency/account/tier, provider payment ID uniqueness, environment separation, and event processing. Reserve local intent before external request; deterministic provider idempotency and recovery after ambiguous timeouts.
2. Implement server-only Bachs client with scoped keys, sandbox/live host isolation, hosted URL validation, bounded requests, server price, customer and reference binding. Do not accept browser amounts or grant from a redirect.
3. Verify provider session and payment server-side against original immutable intent, confirm collected/settled base amount semantics with sandbox evidence; reject underpayment, mismatched reference, user, session, currency, status and duplicates. Reuse atomic ledger grant; ensure callback/webhook/reconcile races grant once, stale events never overwrite success.
4. Add authenticated initialization/verification and signed webhook; persist event handling safely and retry transient failure; reconcile pending sessions and handle refunds/disputes with an explicit policy. Preserve existing payment records and receipts, provider labels, funnel reporting and admin filters.
5. Add explicit independently reversible Bachs checkout enablement and Paystack new-checkout disablement; preserve Paystack verification, existing callbacks/webhooks and outstanding references even after new checkouts switch. Keep direct bank transfer visible if approved and configured. Other gateways unchanged unless owner requests otherwise.
6. Use separate sandbox/live keys and signing secrets through private VPS environment; update deploy preservation and checks. No live defaults, no accidental activation, no secret logging.
7. Add unit, PostgreSQL concurrency, browser, old-reference and regression tests; integrate them into existing CI. Test sandbox local/international card, transfer, crypto and mobile money where available; test failed, expired, underpaid, duplicate, delayed, forged and replayed notifications.
8. Require explicit merchant approval and enabled methods, verified settlement, live smoke authorization and rollback runbook before cutover.

## First committed work
Isolated signature verifier and regression assertions; not imported by any production route. Run `npx tsx scripts/check-bachs-signature.ts`. Execution and CI not yet verified. No schema or production settings changed.

## Merchant-access blocker
Browser Use insufficient credits; account not authenticated. Bachs offers a read-only OAuth MCP at https://mcp.bachs.io/mcp (https://docs.bachs.io/build/ai/mcp). This can verify account capabilities and compliance but cannot configure keys/webhooks; never send keys or OTP in chat. Dashboard access and secure deployment environment are still needed.
