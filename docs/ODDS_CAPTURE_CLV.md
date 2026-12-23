# Odds capture + CLV (shadow design)
Flag ODDS_CAPTURE=shadow, default off. Additive PredictionOddsCapture table:
ENTRY odds/de-vigged prob/book count at publish, CLOSING last pre-kickoff
snapshot from odds refresh. Append-only unique(predictionId,kind), never
backfilled, capturedAt must precede kickoff. No selection/publishing change.
Migration is separate approval; this PR does not apply it. Weekly report:
mean CLV points, beat-close rate, strike/ROI by odds band/market/category/
provider. Public ROI claims only from settled odds-verified rows.
