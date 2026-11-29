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

## Kuda Business / NEXAGEN PLATFORMS LTD: second checkout option (not yet active)

On 29 November 2026 the owner created a **Kuda Business account in the legal company name NEXAGEN PLATFORMS LTD (RC 10015163)**. This supersedes the earlier plan to open Moniepoint or OPay accounts under Nexagen Digital. The bank transfer payee must be **NEXAGEN PLATFORMS LTD** (the registered parent), with BetGenius described as the prediction-analysis service being purchased. Do not put bank details into this repository.

The existing direct bank payment workflow will place **Bank transfer — no card needed** second after Paystack (ahead of Korapay, Flutterwave, and USDT) when the operator enables it, and retains a unique reference, manual submission and administrative confirmation. Manual transfer is NOT instant or auto-confirmed.

**Kuda starter account is not yet ready to receive BetGenius production payments.** The account-creation screen shows ₦50,000 maximum per deposit and ₦300,000 maximum balance. Kuda's documented newly opened account policy further restricts **total incoming transfers to ₦20,000 during the first 24 hours**, which is below the current ₦29,900 Premium plan price. After 24 hours the account can still exceed the ₦300,000 balance cap as sales increase. Do not activate bank transfers until these restrictions are resolved.

Kuda Full Business verification/Enhanced Due Diligence (EDD) should be completed: CAC certificate, status report, MEMART, director/shareholder details, board resolution if requested, official ID, business tax ID, beneficial owner/director self-consent, and business-address verification. Verify the actual tier and deposit limits shown inside the Kuda Business app. Kuda's business-account help pages list Tier 3 unlimited receiving/balance limits, but actual verification approval is authoritative.

**Regulated activity check:** Kuda documents additional due diligence for gaming/betting/lottery businesses; BetGenius sells informational football-analysis subscriptions and does not accept bets or stakes. Do not assume Kuda has approved this activity merely because the holding company opened an account. Obtain a clear support/compliance confirmation that NEXAGEN PLATFORMS LTD may use this account for BetGenius prediction-analysis subscription receipts, describing the business accurately.

Only once Full Business verification, operating limits and merchant/business-activity eligibility are cleared, configure real verified bank details **in private deployment secrets, never in this repo**:

```dotenv
BANK_TRANSFER_BANK_NAME=Kuda
BANK_TRANSFER_ACCOUNT_NUMBER=<owner-verified Kuda business account number>
BANK_TRANSFER_ACCOUNT_NAME=NEXAGEN PLATFORMS LTD
BANK_TRANSFER_BUSINESS_VERIFIED=on
```

The last flag is **off by default** and persisted only after an intentional live activation, not automatically by a deployment secret. Make a small genuine transfer after the 24-hour new-account window and verify the correct beneficiary name, receipt, unique payment reference, admin reconciliation, email receipt and one 30-day subscription grant. Do not enable the flag until the real end-to-end transfer test passes and the owner approves go-live.

Kuda sources: https://business-support.kuda.com/en/articles/16035004-kuda-business-account-limits ; https://business-support.kuda.com/en/articles/15262921-cbn-24-hour-rule-for-new-accounts ; https://business-support.kuda.com/en/articles/16014428-how-to-open-a-full-business-account-with-kuda-business ; https://business-support.kuda.com/en/articles/9748635-documents-needed-to-open-a-business-account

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
