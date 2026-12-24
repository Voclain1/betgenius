/**
 * Paid near-miss review queue (21 Dec 2026): thin-day high-probability
 * markets queue for admin review, separate from other picks, never
 * auto-published. Pins bands, ranking, dedupe, cap, and the no-auto-publish
 * wiring (provenance paid-only, gate re-entry excluded, auto-publish loop
 * untouched).
 */
import { readFileSync } from "node:fs";
import { nearMissConfig, assessNearMiss, selectNearMisses, supplyBelowTarget, type NearMissCandidate } from "../src/lib/paidNearMiss";
import { PAID_REVIEW_PROVENANCE, PAID_ONLY_PROVENANCES, isPaidOnlyProvenance } from "../src/lib/paidOnly";
import { paidReviewOf, publishPriceProblem } from "../src/lib/reviewQueue";

let pass = 0, fail = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else { fail++; console.log(`FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
};
const ok = (name: string, cond: boolean) => eq(name, cond, true);

const cfg = nearMissConfig({});
const base: NearMissCandidate = {
  id: "a", fixtureKey: "f1", marketType: "MATCH_WINNER", selectionKey: "HOME", kickoffDay: "2026-12-22",
  calibratedConfidence: 72, marketProbability: 73, gapPP: 4, bookmakers: 6, quoteAgeMs: 60_000,
  gateConfirmed: false, repeatsExisting: false,
};

// Bands
eq("72/73 = VIP review", assessNearMiss(base, cfg)?.tier, "VIP");
eq("76/77 = PREMIUM review", assessNearMiss({ ...base, calibratedConfidence: 76, marketProbability: 77 }, cfg)?.tier, "PREMIUM");
eq("69 calibrated = nothing", assessNearMiss({ ...base, calibratedConfidence: 69 }, cfg), null);
eq("market 69 = nothing", assessNearMiss({ ...base, marketProbability: 69 }, cfg), null);
eq("gap 16 = nothing", assessNearMiss({ ...base, gapPP: 16 }, cfg), null);
eq("2 books = nothing", assessNearMiss({ ...base, bookmakers: 2 }, cfg), null);
eq("stale quote = nothing", assessNearMiss({ ...base, quoteAgeMs: 3 * 3_600_000 }, cfg), null);
eq("gate-confirmed never queues", assessNearMiss({ ...base, gateConfirmed: true }, cfg), null);
eq("repeat of free pick never queues", assessNearMiss({ ...base, repeatsExisting: true }, cfg), null);
eq("ineligible market never queues", assessNearMiss({ ...base, marketType: "CORRECT_SCORE" }, cfg), null);
eq("over 1.5 eligible", assessNearMiss({ ...base, marketType: "OVER_UNDER" }, cfg)?.tier, "VIP");
eq("kill switch", assessNearMiss(base, nearMissConfig({ PAID_REVIEW_QUEUE: "off" })), null);
ok("reasons name the miss", (assessNearMiss(base, cfg)?.reasons[0].detail ?? "").includes("floor 75"));

// Supply trigger
eq("empty day below target", supplyBelowTarget(0, 0, cfg), true);
eq("3 VIP 2 Premium below", supplyBelowTarget(3, 2, cfg), true);
eq("4 VIP 2 Premium met", supplyBelowTarget(4, 2, cfg), false);
eq("off never triggers", supplyBelowTarget(0, 0, nearMissConfig({ PAID_REVIEW_QUEUE: "off" })), false);

// Ranking, dedupe, cap
const mk = (id: string, fixtureKey: string, conf: number, day = "2026-12-22"): NearMissCandidate =>
  ({ ...base, id, fixtureKey, calibratedConfidence: conf, marketProbability: conf + 1, kickoffDay: day });
const many = Array.from({ length: 10 }, (_, i) => mk(`c${i}`, `fx${i}`, 70 + i));
eq("cap 6 per day (metals off)", selectNearMisses(many, nearMissConfig({ PAID_METALS: "off" })).length, 6);
eq("metals: review cap unlimited", selectNearMisses(many, cfg).length, 10);
eq("best first", selectNearMisses(many, cfg)[0].candidate.id, "c9");
eq("one per fixture", selectNearMisses([mk("x", "same", 74), mk("y", "same", 73)], cfg).length, 1);
eq("already-queued fixture skipped", selectNearMisses([mk("x", "same", 74)], cfg, new Set(["same"])).length, 0);
eq("cap is per day (metals off)", selectNearMisses([...many, ...many.map((c) => ({ ...c, id: c.id + "b", fixtureKey: c.fixtureKey + "b", kickoffDay: "2026-12-23" }))], nearMissConfig({ PAID_METALS: "off" })).length, 12);

// Provenance / never auto-publish wiring
eq("provenance value", PAID_REVIEW_PROVENANCE, "PAID_REVIEW");
ok("paid-only (no free/GOALS leak)", isPaidOnlyProvenance(PAID_REVIEW_PROVENANCE) && (PAID_ONLY_PROVENANCES as readonly string[]).includes(PAID_REVIEW_PROVENANCE));
const pipeline = readFileSync("src/lib/vipPremiumPipeline.ts", "utf8");
ok("gate excludes PAID_REVIEW re-entry", pipeline.includes("PAID_REVIEW_PROVENANCE]"));
ok("auto-publish loop only dedicated generated", pipeline.includes("provenance: { in: [VIP_GENERATED_PROVENANCE, PREMIUM_GENERATED_PROVENANCE] }"));
ok("queue runs after promotion", pipeline.includes("collectPaidNearMisses(now)"));
const queue = readFileSync("src/lib/paidNearMissQueue.ts", "utf8");
ok("queue stamps provenance + tier categories", queue.includes("provenance: PAID_REVIEW_PROVENANCE") && queue.includes("categoriesForReviewTier"));
ok("queue never publishes", !queue.includes("applyReviewAction") && !queue.includes('data: { status: "PUBLISHED"')); 

// Review surface
eq("paidReviewOf reads hold", paidReviewOf({ provenance: "PAID_REVIEW", marketConfirmation: { tier: "PREMIUM", reasons: [{ detail: "market 77% vs PREMIUM floor 80% (−3)" }] } }),
  { tier: "PREMIUM", reasons: ["market 77% vs PREMIUM floor 80% (−3)"] });
eq("ordinary row no hold", paidReviewOf({ provenance: "STANDARD_CURATED" }), null);
eq("approve not price-blocked", publishPriceProblem(
  { marketType: "MATCH_WINNER", selection: { value: "HOME" }, aiJobId: "j", jobPrompt: null, provenance: "PAID_REVIEW" },
  { markets: [] } as never), null);

console.log(`paid-near-miss: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
