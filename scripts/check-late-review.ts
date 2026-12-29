import assert from "node:assert";
import { readFileSync } from "node:fs";
import { classifyLateReview, lateReviewEligible, lateReviewMode, parseLateReviewDraft, sameSelection } from "../src/lib/reassessment/lateReview";

const now = new Date("2026-12-29T12:00:00Z");
const base = { status: "PUBLISHED", kickoff: new Date(now.getTime() + 30 * 3_600_000),
  evidenceAt: new Date(now.getTime() - 60 * 3_600_000), categories: ["FEATURED"],
  provenance: null, now };
assert.equal(lateReviewEligible(base), true, "stale early tip in late window eligible");
assert.equal(lateReviewEligible({ ...base, status: "PENDING_REVIEW" }), true, "pending review eligible");
assert.equal(lateReviewEligible({ ...base, evidenceAt: new Date(now.getTime() - 5 * 3_600_000) }), false, "fresh evidence skipped");
assert.equal(lateReviewEligible({ ...base, kickoff: new Date(now.getTime() + 100 * 3_600_000) }), false, "too early");
assert.equal(lateReviewEligible({ ...base, kickoff: new Date(now.getTime() + 1 * 3_600_000) }), false, "too late");
assert.equal(lateReviewEligible({ ...base, categories: ["VIP"] }), false, "paid excluded");
assert.equal(lateReviewEligible({ ...base, reassessmentStatus: "REVIEW_REQUIRED", hasProposal: true }), false, "waiting draft not overwritten");

const orig = { marketType: "DOUBLE_CHANCE", selection: { side: "HOME", draw: true }, confidence: 74 };
assert.equal(sameSelection(orig, { marketType: "DOUBLE_CHANCE", selection: { draw: true, side: "HOME" } }), true);
const draft = (over: object) => ({ marketType: "DOUBLE_CHANCE", selection: { side: "HOME", draw: true },
  confidence: 72, reasoning: "x".repeat(30), matchPreview: null, overUnderLine: null, overUnderDirection: null, ...over });
assert.equal(classifyLateReview(orig, draft({})).outcome, "REFRESH", "same pick refreshes, no review");
assert.equal(classifyLateReview(orig, draft({ selection: { side: "AWAY", draw: true } })).outcome, "QUEUE", "changed pick queues");
assert.equal(classifyLateReview(orig, draft({ confidence: 58 })).outcome, "QUEUE", "confidence collapse queues");
assert.ok(parseLateReviewDraft(draft({})));
assert.equal(parseLateReviewDraft({ marketType: "X" }), null);
assert.equal(lateReviewMode(undefined), "on");
assert.equal(lateReviewMode("off"), "off");

const worker = readFileSync("src/lib/reassessment/lateReviewWorker.ts", "utf8");
assert.match(worker, /LATE_REVIEW_DRAFT/); assert.match(worker, /LATE_REFRESHED/);
assert.match(worker, /buildGenerationDigest/); assert.match(worker, /MAX_LATE_REVIEWS_PER_RUN/);
const route = readFileSync("src/app/api/admin/generate/reassess/route.ts", "utf8");
assert.match(route, /runLateReview/, "rides reassessment cron");
const health = readFileSync("src/app/api/admin/reassessment/health/route.ts", "utf8");
assert.match(health, /lateQueue/);
const page = readFileSync("src/app/admin/reassessment/page.tsx", "utf8");
assert.match(page, /Late-review queue/); assert.match(page, /Republish draft/);
console.log("check-late-review PASS");
