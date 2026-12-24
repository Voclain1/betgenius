/** Confidence blend shadow checks. Run: npx tsx scripts/check-confidence-blend.ts */
export {};
import { blendConfidence, confidenceBlendEnabled, evaluateBlend } from "../src/lib/confidenceBlend";
import { CALIBRATION_ARTIFACT } from "../src/lib/calibrationArtifact";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, got?: unknown) => {
  if (cond) pass++; else { fail++; console.log(`FAIL ${name}: ${JSON.stringify(got)}`); }
};

ok("flag off by default", !confidenceBlendEnabled({}));
ok("flag shadow on", confidenceBlendEnabled({ CONFIDENCE_BLEND: "shadow" }));

const llmOnly = blendConfidence({ provider: "openai", marketType: "MATCH_WINNER", rawConfidence: 80 });
ok("llm only = raw without artifact", Math.abs(llmOnly.pFinal - 80) < 0.01, llmOnly);
ok("inputs llm only", llmOnly.inputsUsed.join() === "llm");

const withMarket = blendConfidence({ provider: "openai", marketType: "MATCH_WINNER", rawConfidence: 90, marketProbability: 70 });
ok("market pulls overconfident llm down", withMarket.pFinal < 82 && withMarket.pFinal > 70, withMarket.pFinal);
ok("weights renormalise to 1", Math.abs(withMarket.weightsUsed.market + withMarket.weightsUsed.llm - 1) < 1e-9);

const goals = blendConfidence({ provider: "openai", marketType: "OVER_UNDER", rawConfidence: 80, marketProbability: 80 });
const mw = blendConfidence({ provider: "openai", marketType: "MATCH_WINNER", rawConfidence: 80, marketProbability: 80 });
ok("weak goals market penalised", goals.pFinal < mw.pFinal - 3, { goals: goals.pFinal, mw: mw.pFinal });

const full = blendConfidence({ provider: "anthropic", marketType: "DOUBLE_CHANCE", rawConfidence: 80, marketProbability: 78, xgbProbability: 76, poissonProbability: 74, artifact: CALIBRATION_ARTIFACT });
ok("full blend uses 4 inputs", full.inputsUsed.length === 4, full.inputsUsed);
ok("full blend in range", full.pFinal > 70 && full.pFinal < 85, full.pFinal);
ok("no double penalty with artifact", full.weakMarketPenalty === 0);

const unknown = blendConfidence({ provider: "openai", marketType: "MATCH_WINNER", rawConfidence: 85, marketProbability: 75, artifact: CALIBRATION_ARTIFACT });
ok("openai unknown in Nov artifact", unknown.unknownProvider === true);
ok("unknown provider shrinks to market", unknown.weightsUsed.market > unknown.weightsUsed.llm, unknown.weightsUsed);

const ev = evaluateBlend([
  { pFinal: 80, rawConfidence: 90, marketProbability: 75, won: true },
  { pFinal: 60, rawConfidence: 85, marketProbability: 65, won: false },
]);
ok("evaluate brier final beats raw", ev.brierFinal < ev.brierRaw, ev);
ok("evaluate market brier present", ev.brierMarket != null);

console.log(`confidence-blend: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
