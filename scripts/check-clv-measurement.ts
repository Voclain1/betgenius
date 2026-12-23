import assert from "node:assert/strict";
import {
  clvEnabled,
  clvPoints,
  clvRatio,
  isValueCandidate,
  oddsBand,
  summariseClv,
} from "../src/lib/clvMeasurement";

let passed = 0;
const ok = (cond: boolean, label: string) => {
  assert.ok(cond, label);
  passed++;
};

// Flag defaults off, shadow opt-in only.
ok(clvEnabled({}) === false, "default off");
ok(clvEnabled({ CLV_MEASUREMENT: "shadow" }) === true, "shadow on");
ok(clvEnabled({ CLV_MEASUREMENT: "on" }) === false, "no live mode");

// Entry 2.00, market closes fair 55% => beat close.
const s = { entryOdds: 2, closingFairProb: 0.55, won: true };
ok(Math.abs(clvPoints(s) - 0.05) < 1e-9, "clv points +5pp");
ok(Math.abs(clvRatio(s) - 0.1) < 1e-9, "clv ratio +10%");

// Entry 1.20, closes fair 80% => worse than close.
ok(clvRatio({ entryOdds: 1.2, closingFairProb: 0.8 }) < 0, "negative clv");

ok(oddsBand(1.15) === "<1.20", "band low");
ok(oddsBand(1.6) === "1.50-1.69", "band value");
ok(oddsBand(2.4) === "2.00+", "band long");

const summary = summariseClv([
  s,
  { entryOdds: 1.2, closingFairProb: 0.8, won: false },
  { entryOdds: 0, closingFairProb: 0.5 }, // invalid, dropped
  { entryOdds: 1.8, closingFairProb: 1.5 }, // invalid, dropped
]);
ok(summary.n === 2, "invalid dropped");
ok(summary.beatCloseRate === 0.5, "beat close rate");
ok(summary.strike === 0.5, "strike");
ok(Math.abs((summary.roiFlat ?? 0) - 0) < 1e-9, "roi flat zero");
ok(summary.byBand["2.00+"]?.n === 1, "by band");

// Value candidate design gate.
ok(isValueCandidate({ entryOdds: 1.8, modelProb: 0.62, marketFairProb: 0.55 }), "value candidate");
ok(!isValueCandidate({ entryOdds: 1.3, modelProb: 0.85, marketFairProb: 0.75 }), "short odds excluded");
ok(!isValueCandidate({ entryOdds: 1.8, modelProb: 0.57, marketFairProb: 0.55 }), "edge too small");

console.log(`CLV measurement: ${passed} assertions passed`);
