# Odds capture + CLV (shadow design)
Flag ODDS_CAPTURE=shadow, default off. Additive PredictionOddsCapture table:
ENTRY odds/de-vigged prob/book count at publish, CLOSING last pre-kickoff
snapshot from odds refresh. Append-only unique(predictionId,kind), never
backfilled, capturedAt must precede kickoff. No selection/publishing change.
Migration is separate approval; this PR does not apply it. Weekly report:
mean CLV points, beat-close rate, strike/ROI by odds band/market/category/
provider. Public ROI claims only from settled odds-verified rows.

Wiring: sweep rides 2-min notifications dispatch, ENTRY within 3h of publish, CLOSING within 90m pre-kickoff, median odds, quote <=2h old, isolated failures. Enable: set ODDS_CAPTURE=shadow in /opt/betgenius/app.env on VPS (preserved across deploys), restart app container. Disable: ODDS_CAPTURE=off.

## Track-record wiring + coverage audit (Q1 Week 1)
`loadPerformance` attaches ENTRY captures by predictionId (no Prisma
relation; CLOSING is never read for the public record). A capture counts
as confirmed odds at publication only within 3h of publish, before
kickoff, on an unrewritten pick. The public record publishes, per period,
category and month: checked n in the clean series, average and median
odds at publication, and odds coverage (checked with confirmed odds /
checked in series). Clean series starts 1 Jan 2027 (Africa/Lagos):
earlier picks keep checked win rates, historical returns stay
unpublished, nothing is backfilled. Units/return publish only when
coverage >= 80% and included n >= 100; below either gate the page shows
coverage and "Return not published yet". Flat 1 point per included pick,
voids refunded. If the capture table is unavailable the record renders
with zero coverage rather than failing.
