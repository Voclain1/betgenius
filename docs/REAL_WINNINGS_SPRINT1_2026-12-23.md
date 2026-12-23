# Real-winnings sprint 1 — audit and design (Dec 23, 2026)

Goal: users feel BetGenius gives the best, with real winnings at good odds.
Constraint: parallel to current workflow; nothing here changes live selection,
publishing, pricing or settlement. Draft/shadow only.

## Settled performance on record (repo docs, Nov 13, 2026 measurement)

Source: `docs/PAID_PREDICTIONS_QUALITY_2026-11-13.md`,
`docs/PAID_VALUE_CALIBRATION_2026-11-13.md`. Prices are near-closing median
from `FixtureOddsCache` (one row per fixture, last pre-kickoff quote);
`Prediction.odds` is stored null for ordinary picks. December settled
performance has NOT been re-measured against production in this sprint —
that needs a read-only production run of `measure-paid-performance.ts`.

| Feed | n | Strike | Median odds | ROI flat |
|---|---|---|---|---|
| VIP | 517 | 79.6% | 1.19 | -3.1% (n=426 priced) |
| VIP dedicated | 106 | 82.4% | 1.14 | -5.4% |
| VIP ordinary | 411 | 79.0% | 1.22 | -2.4% |
| PREMIUM | 336 | 79.0% | 1.19 | -2.9% |
| BANKER | 399 | 75.2% | 1.22 | -3.9% |
| GENIUS | 926 | 75.4% | 1.23 | -2.9% |
| All free singles | 3,363 | 71.0% | 1.33 | -6.2% |

Odds-band calibration (2,037 settled singles): realised strike beats market
only below 1.35; at 1.50-1.69 realised 55.6% vs market 59.3%, 1.70-1.99
42.0% vs 52.0%, 2.00+ 37.3% vs 41.6%. Model Brier worse than market
(0.195 vs 0.182 validation). Over/under (-12.5% ROI) and BTTS (-9.1%) are the
most overconfident markets.

**Conclusion:** low odds are the current design (75-87% market band = fair
1.15-1.33), and simply moving Premium to 1.50-2.20 today would likely lose
MORE, because the model has shown no edge in that band yet. Value odds must
be earned by measurement first: shadow CLV + settled ROI per band/market,
then promote only bands with proven edge over >=200 settled picks.

## Value-odds Premium design (shadow first)

- Candidate: entry odds 1.50-2.20, model edge >5pp over de-vigged market,
  >=5 books, quote <=2h, >=60min publish lead (same hygiene as paid gate).
- VIP stays safer (current band); Premium becomes the value tier only after
  shadow proof. Two products, two promises — copy must say so honestly.
- Promotion rule: band/market shows mean CLV > 0 AND flat ROI >= 0 over
  >=200 settled shadow picks, Wilson CI reported. No band, no launch.
- Specialisation candidates for edge: African/Nigerian leagues, women's
  football, lower divisions, Double Chance / Over 1.5 — measure per niche.

## CLV measurement plan

Today: no closing-line archive; `FixtureOddsCache` keeps only the last
pre-kickoff quote, and entry price exists only for dedicated paid picks
(publication quote evidence). CLV is therefore only partially measurable.

Plan (additive, flag `CLV_MEASUREMENT=shadow`, default off):
1. `src/lib/clvMeasurement.ts` (this PR): pure CLV maths, odds bands,
   summary by band, value-candidate test. No I/O, no schema, not imported
   by production paths.
2. Next (separate approval): capture entry odds + de-vigged prob at publish
   for every pick (extend publication quote evidence), and snapshot closing
   quote in the last pre-kickoff odds refresh into an append-only table.
   Schema change = own PR + migration approval.
3. Weekly shadow report: mean CLV, beat-close rate, strike/ROI by odds
   band, market, category, tier. Publish internally; public claims only
   from settled, odds-verified rows (track-record PR #260 rules).

## Builder / accumulator guidance design

- 2-3 legs only, combined 2.00-3.00, legs from proven bands, never same
  fixture, stake guidance flat 1u / max 2% bankroll, stop rules.
- Every builder settled and recorded like a pick before marketing it.
- Premium doubles remain deferred until access/pricing design + measured
  doubles ROI exist (existing decision).

## Risks

- Promising winnings: never guarantee; 18+, responsible-play copy stays.
- Odds availability: published price must be bettable when users read it;
  stale odds killed trust before (Bet of the Day, Dec 20).
- Sample size: December numbers unmeasured; do not market November ROI.
