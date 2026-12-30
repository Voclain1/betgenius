# Member referral

Invite a friend: **give 3 days, get 7 days.** A member shares
`betgenius.ng/r/BG-XXXXXX`; when a friend joins with that link and pays for
VIP or Premium, the friend gets 3 extra days on the tier they bought and
the member gets 7 extra days stacked on their access (7 days of VIP if
they are free or lapsed). Rewards land **48 hours** after the qualifying
payment clears. Preview: `/dashboard/referral` (draft, not live until
merged and the schema is pushed — see "Deploy" below).

## Rules

- **First payment only**, one reward per friend, one attribution per
  referred account ever (`ReferralAttribution.referredUserId` unique).
- **Qualifying payment**: the friend's first *granted* ledger row
  (`PaymentAttempt.entitlementGrantedAt` set) must be a gateway payment —
  Paystack, Flutterwave, Korapay or Bachs — for VIP/PREMIUM with
  amount > 0. Bank transfer and USDT (admin-approved manual payments),
  free/comped grants and zero-amount rows never qualify. An excluded
  first payment is **flagged**: the attribution closes as `REJECTED` with
  `rejectionReason = FIRST_PAYMENT_EXCLUDED_PROVIDER` (etc.) and a later
  gateway payment does not revive it.
- **Cap**: a referrer earns at most **12 free weeks per calendar year**
  (Africa/Lagos). At the cap they get 0 for further friends that year;
  the friend still gets their 3 days (`referrerRewardCapped` records it).
- **Refund clawback**: if the qualifying payment's ledger row later reads
  `refunded`/`reversed`, the attribution moves to `CLAWED_BACK` and both
  extensions come back off the period ends (days bought since stack on
  top, so exactly the reward is removed). Before the 48-hour reward lands
  there is nothing to take back.
- **Self-referral / abuse checks at claim**: same account, same
  normalized email (Gmail dots/`+tags`/`googlemail.com` collapsed),
  referred account older than 7 days, referrer account not older than the
  friend, or any prior payment (granted ledger row, approved manual
  payment, or an existing paid tier) all refuse the claim.

## Flow

1. `GET /r/[code]` sets the `bg_ref` cookie (30 days, httpOnly, lax) and
   redirects to `/register`. No database read; a bad code sets nothing.
2. Claim at sign-up, best-effort so it can never break registration:
   `POST /api/register`, Google button (`events.createUser` in
   `lib/auth.ts`), Google One Tap (new accounts only), plus a fallback
   claim on `/dashboard/referral`. `User.referralCode` is minted lazily
   (`ensureReferralCode`, CAS on null) at sign-up and on the referral page.
3. The sweep (`lib/referralSweep.ts`) rides the notifications dispatch
   cron (`/api/admin/notifications/dispatch`, every 2 minutes) like email
   and odds capture — no new scheduler entry, failures isolated.
   Qualification is **derived from the payment ledger**, never hooked
   into a payment path, so no webhook/callback/admin approval can grant
   twice or miss. Status flow: `PENDING → QUALIFIED` (reward due +48h)
   `→ REWARDED`, or `→ REJECTED` (flagged) / `→ CLAWED_BACK` (refund).
4. Exactly-once: `qualifyingPaymentRef` unique; every status move is a
   compare-and-set; subscription writes CAS on the period end inside the
   same transaction as the status claim. A live paid period stacks from
   its current end; an unbounded comped period (null end) is left alone
   and the days are recorded on the attribution only.

Pure rules live in `lib/referral.ts` and are asserted by
`npm run check:referral` (`scripts/check-referral.ts`).

## Deploy

Additive schema only: `User.referralCode` (unique, nullable) and the new
`ReferralAttribution` table. **`prisma db push` is required before this
code serves traffic** — the build's schema-sync check fails while the
database is behind the schema, by design. No backfill: existing members
get a code on first visit to `/dashboard/referral`.

## Caveats

- Clawback triggers when the ledger row's status flips to
  `refunded`/`reversed` (the Bachs refund path and Paystack reversals
  write this). A refund settled entirely outside those paths needs the
  ledger row updated for the sweep to see it.
- A friend whose first access is a comped paid tier with no payment
  behind it stays `PENDING` (no ledger row to derive from); if they later
  pay through a gateway, that first granted payment decides.
- The 48-hour hold is measured from `entitlementGrantedAt`, not from
  when the sweep first sees the payment.
