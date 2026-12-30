# Booking codes — Phase 1 (admin paste)

SportyBet, Bet9ja, BetKing, 1xBet. No official bookmaker API is used and no
bookmaker password is ever entered or stored on BetGenius.

## Daily workflow (admin)
1. Open the bookmaker account (Voclain's own accounts), build the slip
   from the published picks for that audience, generate its booking code.
2. Verify the code loads the right slip; note the total odds shown.
3. Paste at `/admin/booking-codes`: bookmaker, audience (Free / VIP /
   Premium only), label, code, odds, Lagos date, expiry (default 23:59 Lagos).
4. One code per bookmaker + audience + day; saving again replaces it.
   Switch off instantly if a leg is void/postponed or odds move badly.

## Who sees what
Codes show as a flashy strip at the top of category pages, just before the first tip, and on `/multi-bets`: one button per bookmaker with the code itself and a copy icon on the button (tap = copied, no "Copy code" words). Free sees Free codes,
active VIP sees Free+VIP, active Premium sees all. Premium codes never
reach VIP/free (server-side audience filter, expired paid = Free only).
Odds reload live on the bookmaker and can move; copy says so.

## Before live
Additive `BookingCode` table needs the approved additive db-push, then
merge + deploy. Phase 2 (later, separate approval): trial a code
converter API with human verification of every converted slip before
publishing; never auto-publish converted codes unverified.

## Legs, hub grid and archive (31 Dec 2026)
`BookingCode.legsJson` (additive, nullable) stores the slip's selections:
`[{fixture, market, selection, kickoffWAT, odds?}]`, entered in admin one leg
per line (`fixture | market | selection | kick-off WAT | odds`) or sent by
the daily workflow as `legs` on the admin API. `bookedAt` records when the
slip was booked (defaults to save time). Category strips, homepage strips
and the hub show legs count, expandable selections, total odds (entered
total, else the full legs product), booked time and first kick-off, with
tap-to-copy and share text. `/booking-codes` is a server-rendered category x
bookmaker grid (SportyBet / Bet9ja / BetKing / 1xBet): free codes public,
Banker shown but code-gated behind a free account, VIP/Premium existence
shown with code + selections only for entitled members. Past free codes sit
in the dated, noindex `/booking-codes/archive` (14 days); admin records
WON / LOST / VOID after full time (`settledResult`), never inferred.

## Before live (legs)
Additive `legsJson` / `bookedAt` / `settledResult` / `settledAt` columns
need the approved additive db-push before merge + deploy. Until then the
code must not deploy: reads select the new columns.
