# Odds capture + CLV (shadow design)
Flag ODDS_CAPTURE=shadow, default off. Additive PredictionOddsCapture table:
ENTRY odds/de-vigged prob/book count at publish, CLOSING last pre-kickoff
snapshot from odds refresh. Append-only unique(predictionId,kind), never
backfilled, capturedAt must precede kickoff. No selection/publishing change.
Migration is separate approval; this PR does not apply it. Weekly report:
mean CLV points, beat-close rate, strike/ROI by odds band/market/category/
provider. Public ROI claims only from settled odds-verified rows.

Wiring: sweep rides 2-min notifications dispatch, ENTRY within 3h of publish, CLOSING within 90m pre-kickoff, median odds, quote <=2h old, isolated failures. Enable: set ODDS_CAPTURE=shadow in /opt/betgenius/app.env on VPS (preserved across deploys), restart app container. Disable: ODDS_CAPTURE=off.
