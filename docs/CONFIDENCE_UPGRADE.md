# Confidence upgrade — LLM + market + XGBoost/Poisson blend (shadow)

**Decision (Voclain, 24 Dec 2026): abandon neither.** LLM keeps context
(form/news/motivation), market is the benchmark, XGBoost/Poisson add
statistical structure once proven. Quality/ROI/winnings over anything.
No API-Football restructuring: all inputs reuse existing fixture/odds cache
and settled history; zero new API calls.

## Current state (evidence)
- Raw confidence = LLM self-report, uncalibrated. Dec 2026 strike fell to
  ~63%; Brier worse than market. Goals markets ~53% (46.5% of checked).
- `src/lib/calibration.ts` already fits hierarchical per-provider Platt +
  per-market intercepts on settled history; artifact `cal-20261113-1`
  (3,814 rows, Aug–Nov) is **inactive** (failed held-out week) and predates
  OpenAI. Weak-market shifts already measured: OVER_UNDER −0.32, BTTS −0.26.
- `research/forecasting/` Poisson + XGBoost 1X2: well-built, **never
  real-trained, not live**, pre-registered gates (≥300 test, ≥70% coverage,
  beat Poisson/base log-loss, ECE ≤0.05).

## This PR (shadow only, flag off default)
`src/lib/confidenceBlend.ts`: logit blend
`p_final = .50·market + .30·llm_cal + .15·xgb + .05·poisson`
(weights renormalise over available inputs; starting priors, not fitted),
weak-market penalty (never double-counted with artifact shift), unknown
provider (openai pre-refit) shrinks toward market, `evaluateBlend` Brier
vs raw/market. `CONFIDENCE_BLEND=shadow` logs p_final beside raw; raw never
overwritten; no publish/selection change.

## Sequence to live (each step gated)
1. **Refit calibration** (`scripts/fit-calibration.ts`, read-only) including
   Dec rows + openai/groq providers; chronological walk-forward + held-out
   week; activation only by pre-registered rule.
2. **XGBoost real run** on owner-approved isolated machine (dump restore);
   gates verdict. If pass: shadow scorer logs XGB+Poisson per fixture
   (export trees to TS/ONNX or capped sidecar; weekly offline retrain,
   versioned artifact, rollback flag). Add goals-market XGB, Elo, odds
   movement, lineups/xG only when point-in-time proven.
3. **Shadow blend 2–4 weeks**: log p_final + inputs + entry/closing odds
   (odds capture shadow live 24 Dec) per pick; fit blend weights
   chronologically per provider/market.
4. **Live gate**: ≥200 settled shadow, Brier beats raw and market-alone,
   ECE ≤0.05, CLV ≥0 — then metals bands use p_final instead of calibrated
   LLM confidence, behind flag with rollback.

## Risks
Small samples per provider×market (shrinkage k=150), near-close price
leakage in historical fits (point-in-time shadow log is the cure), XGB thin
histories/no odds features, Python serving cost on shared VPS.
