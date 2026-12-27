# Paid metals — Platinum / Gold / Silver / Bronze

Owner decision, 24 Dec 2026: no limit on paid games (VIP and Premium may
carry far more than 7), categories inside the paid tiers, quality across all
paid categories, no supply gates or starvation, paid tier gets the best
pipeline from all leagues (top, medium, small) and all favourable markets,
benchmark survivors are never thrown away, admin is alerted at least a day
ahead, quality / ROI / winnings over anything.

## The honest line

"No supply gates" removes **artificial caps**. It does not remove the
**quality gate**. A pick is sold only when statistical analysis and the
bookmakers' prices independently agree (calibrated ≥75, de-vigged market
75–87%, gap ≤10pp, ≥5 bookmakers, fresh quote). Padding a feed with picks
that failed that benchmark would destroy ROI — the opposite of the goal.
Supply grows by widening where we look and keeping everything that survives,
not by lowering the bar.

## Bands (`src/lib/paidMetals.ts`, env-tunable `PAID_METAL_*`)

| Metal | Who sees it | Bar |
|---|---|---|
| **Platinum** | Premium only | Gate-clearing, calibrated ≥80, market ≥80%, gap ≤6pp, ≥8 books, edge (calibrated − market) ≥−2pp |
| **Gold** | VIP + Premium | Gate-clearing, calibrated ≥78, market ≥78%, gap ≤8pp |
| **Silver** | VIP + Premium | Every other gate-clearing pick, unlimited |
| **Bronze** | VIP + Premium | Near-miss benchmark (≥68/≥68, gap ≤15pp, ≥3 books) **and admin-approved**. Never auto-published, always labelled |

Market above 86.96% (fair odds < 1.15) earns no metal: too short to sell.
Platinum is scarce by design — the 80+ band is the only segment with
measured positive ROI, and scarcity is the Premium prestige.

## What starvation was removed

- **League scope**: dedicated pass targets all generation tiers every day
  (CORE + SECONDARY + FALLBACK + DEEP_FALLBACK), not thin days only.
  Friendlies (experimental sides) and senior women's (thin books) stay out
  for data quality; the gate checks pricing directly either way.
- **Attempt/spend caps**: 16→32 attempts per kickoff day, 24→48 model calls
  per Lagos day (inside the previous env clamps). These remain cost guards,
  not supply gates. Throughput is still bounded by pass frequency
  (1 fixture/run, ~25s/job, cron every ~15 min).

## API-Football budget impact (owner constraint)

No restructuring of API-Football usage, and nothing here starves free or
other generation:

- Targeting, gate, near-miss queue, forecast, alerts, dashboard, email and
  track record read **existing DB/cache only** (`FixtureOddsCache`,
  predictions, ledger). Zero new API calls.
- Odds warming is unchanged: at most 12 fixtures priced per run, only
  inside 24h of kickoff, with the existing empty-fetch back-off. Wider
  league scope only reorders which cached candidates qualify first.
- Every paid attempt targets a fixture ordinary generation already covered,
  reusing its context; the pass still refuses to run when API quota
  headroom falls under the existing `PAID_PASS_MIN_QUOTA_HEADROOM` guard.
- The only increased spend is model calls (attempts/spend caps above),
  not API-Football calls.
- **Curation cap**: paid tagging no longer stops at 15/day or per-market
  rationing. Every row above the hard floor is tagged.
- **Review cap**: near-miss queue cap 6/day → unlimited, and it scans every
  day, not only below-target days.
- **Feed cap**: paid feeds show every qualified pick (no 60-row cut, no
  one-per-fixture dedupe). Free feeds unchanged.
- **One-per-fixture discard**: up to 2 promoted per fixture across market
  families (result / goals / BTTS — never a win pick plus its double-chance
  twin). `PAID_METAL_MAX_PER_FIXTURE=0` removes even that.

## Survivors are never thrown away

Gate-passing runners-up, duplicate-fixture survivors and Bronze-benchmark
near-misses are retained as `PAID_REVIEW` with metal, edge, fair odds and
reasons frozen into `marketConfirmation`, for an admin decision in
`/admin/review`. Only true rejects (below Bronze benchmark) and repeats of
free picks are archived.

## Day-ahead admin alerts (`src/lib/paidSupplyForecast.ts`)

Forecast for today/tomorrow/day-after: published VIP/Premium, count by
metal, retained candidates awaiting review, covered fixtures. Alerts fire
on the settle run when **tomorrow or the day after** projects below target
(default VIP 4 / Premium 3, `PAID_SUPPLY_*_TARGET`) or candidates wait while
Premium is short. Recipient: `PAID_OPS_ALERT_EMAIL`, falling back to admin
accounts under metals so the warning is never silent. Once per day/cause.

## Surfaces

- **Dashboard**: Platinum / Gold / Silver / Bronze sections, unlimited rows,
  dedupe by row not fixture.
- **Daily email**: metal sections; Platinum only ever in Premium mail
  (tagged PREMIUM only, filtered again in the producer).
- **Track record**: settled record by metal with flat-stake return at
  recorded entry prices (shown at ≥30 priced settled picks), beside the
  by-market table.

## Storage / migration

**No migration needed.** Metal, edge and fair odds freeze into the existing
`marketConfirmation` JSON at promotion/approval, like tier and entry price
already do. Legacy rows derive a metal from their frozen confirmation.
Optional later: an indexed `metal` column if metal-filtered queries need it.

## Rollback

`PAID_METALS=off` restores caps, scope, one-per-fixture discard, tier
sections and alert behaviour with no deploy. Band thresholds are
`PAID_METAL_*` env vars. Bronze still requires a human either way.

## Known limits

- Ordinary generation coverage still decides which fixtures exist to target;
  adaptive coverage widens when thin, but a league ordinary generation never
  discovers cannot supply paid picks. Paid-first discovery is the next step
  if forecast covered-fixture counts stay low.
- Books price most fixtures ~24h out, so day-after supply banks late; the
  forecast/alert makes that visible a day ahead instead of surprising.
- Platinum supply will be small on many days. That is the design: Gold and
  Silver carry volume, Platinum carries prestige and ROI.

## Ranked slate (27 Dec 2026)
Platinum/Gold = best quality, consistent winning. Silver/Bronze = more games, bigger prices/ROI, clearly labelled risk. One pick per game always; count is games. Odds shown on paid picks. Warming budget unchanged (12/run) but window 72h and split half today / half tomorrow+ so tomorrow banks. Bronze still admin-approved in Phase 0+1; auto-Bronze/value shadow next.

## Admin-curated top games
Paid Picks Review suggests top games 2-5 days out with no qualified paid pick.
Admin can create a tip (incl. Asian handicap +0.5/+1, DC, DNB, winner, goals, BTTS)
with real odds required. Curated picks are Silver/Bronze only, audited, and wait
for final approve/reject before subscribers see them. Whole-line Asian handicap
push settles VOID; quarter lines are refused (half-win/loss not supported).
