# BetGenius VIP / Premium 30-day pricing experiment — 29 November 2026

## Owner-approved proposal

One-time 30-day access, no automatic renewal. Price change takes effect ONLY after the reviewed PR is merged and deployed.

| Tier | Prior NGN | New NGN | Prior USDT | New USDT |
| --- | ---: | ---: | ---: | ---: |
| VIP | ₦20,000 | **₦14,900** | $15 | **$11** |
| Premium | ₦50,000 | **₦29,900** | $35 | **$21** |

The USDT values are fixed, deliberate plan prices, **not** a real-time foreign-exchange calculation. Do not portray them as an FX guarantee. Future pricing adjustments require a new immutable reference version and regression checks.

Keep plan tiers, actual prediction access, 30-day entitlement, admin-only protected operations, analytics, and all quality/confidence floors unchanged.

## Technical design and migration-safe guarantees

- `src/lib/pricing.ts` is still the one current-price table used by the pricing page, analytics, Paystack, Korapay, Flutterwave, and manual bank/USDT requests.
- New online payment references carry server-issued immutable version **p2** (`bg_VIP_p2_...`, `fw_PREMIUM_p2_...`, `kp_VIP_p2_...`).
- Older references with no version remain valid at the **old** amounts. This matters for bank transfers initiated in a browser before the deploy and completed after it. A payment completed at the amount actually quoted must not be rejected because the pricing page now shows a new offer.
- Paystack's old provider-minted references also remain priced at the old rate (only the old, verified subscriber-bound reference can claim that checkout).
- Korapay's pending `PaymentAttempt.amountKobo` is the original server-saved quote; use it to verify the gateway charge. Flutterwave's original quote is bound to its reference version. All payments still require independently verified successful status, correct user/tier/reference/currency, and exactly-once 30-day entitlement.
- Existing bank and USDT `ManualPayment` rows preserve their quoted `amountNgn`/`amountUsdCents`; the 48-hour reuse logic no longer reuses stale-amount requests. A previously issued payment page keeps the original amount. Administrator approval cannot automatically alter that quote.
- An ordinary current-tier price **must not** buy an older, higher-price checkout (and vice versa), and tier substitution is rejected.
- No database migration is needed.

## Nexagen Digital: second option, only when verified

The website already implements direct bank payment and administrator approval. The checkout method selector now places a **Bank transfer — no card needed** option second, immediately after Paystack, ahead of Korapay, Flutterwave and USDT. Displayed transfer details remain server configured. The customer's recipient-account name MUST be the name actually confirmed in their banking app.

The owner intends to open a **registered Nexagen Digital business account** at either Moniepoint Business or OPay Business. No bank or account number has been supplied or invented. **Do not activate** direct bank transfer before the business account has been opened and ownership details verified.

Activation requires both:

```dotenv
BANK_TRANSFER_BANK_NAME=<actual verified institution name>
BANK_TRANSFER_ACCOUNT_NUMBER=<actual verified account number>
BANK_TRANSFER_ACCOUNT_NAME=<actual verified recipient name, ideally Nexagen Digital>
BANK_TRANSFER_BUSINESS_VERIFIED=on
```

All four are needed to offer a new BANK checkout. The boolean flag is **off by default**, and the VPS deploy helper preserves it from an explicitly approved production activation rather than auto-promoting settings from the incoming secret. Put actual bank details only into the private server/GitHub `PROD_ENV_FILE` secret and verify the recipient name with a small real transfer before setting the flag to `on`. Never print account credentials or unrelated environment variables into CI logs. The user-facing `/pay/[id]` retains account-copy controls, a payment code, instructions, proof submission and manual activation. Do not describe the bank transfer as instantly activating the subscription or use an unsecured customer proof as payment verification.

Before launch, confirm account-holder legal name matches Nexagen Digital registration and that provider rules allow selling football analysis/prediction subscriptions. BetGenius does not process stakes or manage customer wagers.

## Measurement / 30-day decision

Start the 30-day experiment from the **actual production deployment time**, not the date of this document. Record the start and review date in release notes. Evaluate and decide whether to keep, revert, or revise after 30 days; **do not automatically change prices without a reviewed release**.

Measure by tier and method: qualified pricing visitors, checkout starts, gateway-confirmed purchases, paid conversions, net revenue, pending/failed payments, old-price checkout successful settlements, new-payer share, upgrades, repeat renewals, bank transfer manual confirmation lag, and support/refund complaints. Compare against an equivalent preceding 30-day baseline, note traffic/channel/seasonality shifts. The break-even subscription growth vs prior prices is about **34.2% for VIP** and **67.2% for Premium**, before payment fees. Do not claim a causal uplift from a simple before/after comparison.

## Release checks

- Existing legitimate transactions at the previous price still grant exactly one paid period.
- New `p2` transactions charge the new price and reject the previous price.
- Paystack, Korapay, Flutterwave, manual bank and USDT can only grant after their existing verification/authorization checks; amounts are correct and isolated by tier.
- Existing active subscribers keep their paid access and 30-day entitlement; early renewal extends their term.
- Bank option hidden until **all** business-account config and the operator verification flag are present, and when enabled appears second with a clear manual-settlement message.
- Never expose a fake bank number. Mobile and desktop payment selection remain accessible.
- Verify `preflight`, `prediction-reliability`, `check:payments`, `check:onetime-fallback`, `check:paystack-entitlement`, rollout env preservation and the production build before merge.
- Production smoke-check the price on `/pricing` AND each provider's checkout-created amount; retain rollback path. Price rollback must not reject `p2` transactions awaiting settlement (add a new version on subsequent changes).

**Do not merge/deploy or turn on bank transfer before the PR passes review.**
