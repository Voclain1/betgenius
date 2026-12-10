/**
 * Half-price batch calls and prompt caching (src/lib/ai/modelBatch.ts). Pure
 * rules plus wiring: which calls may wait for a batch, when one goes instant
 * instead, how it is priced, and that every scheduled pass treats a queued
 * call as "come back later", never as a failure. No database, no network.
 *
 *   npx tsx scripts/check-model-batch.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  batchEligible, batchKeyFor, decideBatchAction, isBatchPending, BatchPendingError,
  BATCH_MIN_LEAD_MS, BATCH_PATIENCE_MS, BATCH_RESULT_TTL_MS, BATCH_SYNC_LEAD_MS,
} from "../src/lib/ai/modelBatch";
import { shouldFailOver } from "../src/lib/ai/analysis";
import { estimateCostUsd, providerOf } from "../src/lib/generation/stats";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const H = 3_600_000;
const NOW = new Date("2026-12-10T09:00:00Z");
const at = (h: number) => new Date(NOW.getTime() + h * H);
const row = (status: string, o: { ageH?: number; doneAgoH?: number | null } = {}) =>
  ({ status, createdAt: at(-(o.ageH ?? 0.25)), completedAt: o.doneAgoH == null ? null : at(-o.doneAgoH) });

// ── which calls may wait ────────────────────────────────────────────────────
ok(BATCH_MIN_LEAD_MS > BATCH_SYNC_LEAD_MS, "queued only well before the point where a call goes instant");
ok(batchEligible(at(7), NOW) && !batchEligible(at(5), NOW) && !batchEligible(null, NOW), "only matches 6h+ away are queued");
process.env.MODEL_BATCH_MODE = "off";
ok(!batchEligible(at(48), NOW), "MODEL_BATCH_MODE=off: every call instant");
delete process.env.MODEL_BATCH_MODE;

// ── one call's decision ─────────────────────────────────────────────────────
const far = at(30), near = at(2);
eq(decideBatchAction(null, far, NOW), "enqueue", "first time: queued");
eq(decideBatchAction(null, near, NOW), "instant", "kickoff near: instant, never queued");
eq(decideBatchAction(row("SUBMITTED"), far, NOW), "wait", "in a running batch: wait");
eq(decideBatchAction(row("QUEUED"), far, NOW), "wait", "queued: wait");
eq(decideBatchAction(row("SUBMITTED", { ageH: BATCH_PATIENCE_MS / H + 0.1 }), far, NOW), "instant", "waited too long: instant");
eq(decideBatchAction(row("SUBMITTED"), near, NOW), "instant", "kickoff came near while waiting: instant");
eq(decideBatchAction(row("SUCCEEDED", { doneAgoH: 1 }), far, NOW), "use", "answer ready: used");
eq(decideBatchAction(row("SUCCEEDED", { doneAgoH: 1 }), near, NOW), "use", "...even close to kickoff");
eq(decideBatchAction(row("SUCCEEDED", { doneAgoH: BATCH_RESULT_TTL_MS / H + 1 }), far, NOW), "requeue", "a stale answer is asked again");
eq(decideBatchAction(row("FAILED"), far, NOW), "instant", "a failed batch never leaves a pick waiting");
eq(decideBatchAction(row("CONSUMED"), far, NOW), "requeue", "an answer already used is not replayed");
eq(decideBatchAction(row("WHATEVER"), far, NOW), "instant", "unknown state: instant");

// ── keys ────────────────────────────────────────────────────────────────────
const k = (o: object) => batchKeyFor({ intent: "EARLY_FREE", fixtureApiId: 5, kickoff: "2026-12-12T15:00:00Z", categories: ["VIP", "FEATURED"], ...o });
eq(k({}), k({ categories: ["FEATURED", "VIP"] }), "category order does not change the key");
ok(k({}) !== k({ intent: "BANKER_PASS" }) && k({}) !== k({ fixtureApiId: 6 }) && k({}) !== k({ kickoff: "2026-12-12T17:00:00Z" }), "intent, fixture and kickoff each change the key");
ok(batchKeyFor({ homeTeamApiId: 1, awayTeamApiId: 2, kickoff: NOW }).startsWith("SCHEDULED|t1-2|"), "no fixture id: teams; no intent: SCHEDULED");

// ── never a failure, never a failover ──────────────────────────────────────
const pending = new BatchPendingError("x#1", "queued");
ok(isBatchPending(pending) && !isBatchPending(new Error("boom")), "pending is recognised by name");
ok(shouldFailOver(pending) === false, "a queued call never fails over to another model");

// ── price ───────────────────────────────────────────────────────────────────
const full = estimateCostUsd("anthropic:claude-haiku-5-5", 12_000, 9_000);
const half = estimateCostUsd("anthropic:claude-haiku-5-5:batch", 12_000, 9_000);
ok(Math.abs(half - full / 2) < 1e-12 && half > 0, "a batch answer is priced at half");
eq(providerOf("anthropic:claude-haiku-5-5:batch"), "anthropic", "...and still counts as the primary provider");

// ── wiring ──────────────────────────────────────────────────────────────────
const src = (p: string) => readFileSync(p, "utf8");
const provider = src("src/lib/ai/providers/anthropic.ts");
ok(/cache_control: \{ type: "ephemeral" \}/.test(provider), "the system prompt is cached");
ok(/completeThroughBatch\(params/.test(provider) && /batched \? ":batch" : ""/.test(provider), "provider routes through the batch hook and marks batch answers");
ok(/cache_creation_input_tokens/.test(provider) && /\* 1\.25/.test(provider) && /\* 0\.1/.test(provider), "cache writes and reads recorded at what they cost");

const gen = src("src/lib/ai/generate.ts");
ok(/batchable === true && !rawInput\.manual && !rawInput\.quotaExperiment && batchEligible\(kickoff\)/.test(gen), "only scheduled, non-manual, non-experiment calls 6h+ out are batchable");
ok(/if \(isBatchPending\(err\)\) throw err;\s*await recordGenerationFailure/.test(gen), "a queued call is not logged as a failed generation");
ok(/const \{ batchable, \.\.\.rawInput \} = withFlag/.test(gen), "the flag is not persisted on the job");

const worker = src("src/lib/generation/worker.ts");
ok((worker.match(/generateAndPersistPrediction\(\{ batchable: true,/g) ?? []).length === 4, "ordinary/early, Goals, Banker and VIP passes opt in");
ok(/generateAndPersistPrediction\(\{\n\s+home: t\.homeTeam, away: t\.awayTeam, league: t\.leagueName, leagueApiId: t\.leagueApiId,\n\s+kickoff: t\.kickoff\.toISOString\(\), round: t\.round,\n\s+\/\/ FEATURED is calibration only/.test(worker), "the single-fixture combo pass stays instant");
ok(/generateAndPersistPrediction\(\{\n\s+home: target\.homeTeam,/.test(worker), "the single-fixture European pass stays instant");
for (const [backoff, name] of [
  [/isBatchPending\(err\)\) \{ markDeferred\(report, label, c\.kickoff\.toISOString\(\)\); continue; \}\s*const message = err\?\.message \?\? String\(err\);\s*const outage/, "ordinary/early: no attempt recorded"],
  [/isBatchPending\(err\)\) \{ markDeferred\(base, label, t\.kickoff\.toISOString\(\)\); continue; \}\s*const message = err\?\.message \?\? String\(err\);\s*await backOffGoalsFixture/, "Goals: no back-off"],
  [/isBatchPending\(err\)\) \{ markDeferred\(base, label, t\.kickoff\.toISOString\(\)\); continue; \}\s*await backOffBankerFixture/, "Banker: no back-off"],
  [/isBatchPending\(err\)\) \{ markDeferred\(base, label, t\.kickoff\.toISOString\(\)\); continue; \}\s*const message = err\?\.message \?\? String\(err\);\s*await backOffVipPremiumFixture/, "VIP: no back-off"],
] as const) ok(backoff.test(worker), `a queued call is deferred, not failed (${name})`);
ok((worker.match(/>= (opts\.limit|runLimit|BANKER_PASS_RUN_LIMIT)\) break;/g) ?? []).length === 4, "waiting fixtures do not use a run's limit (4 passes)");
ok(/batchLookahead\(\)/.test(worker), "passes look ahead past waiting fixtures");
ok(/await syncModelBatches\(\);\s*return holder;/.test(worker) && /async function releaseLock[\s\S]{0,200}await syncModelBatches\(\);/.test(worker), "batches sync when a run starts and ends");

const fav = src("src/lib/generation/favouredRun.ts");
ok(/generateAndPersistPrediction\(\{ batchable: true,/.test(fav) && /isBatchPending\(err\)\) \{ report\.deferred\+\+; continue; \}\s*completed\+\+;\s*\/\/ Not rejected/.test(fav), "favoured pass: opts in, defers without back-off");
ok(/if \(completed >= runLimit\) break;/.test(fav) && /await syncModelBatches\(\); \/\/ collect/.test(fav) && /async function release[\s\S]{0,120}await syncModelBatches\(\);/.test(fav), "favoured pass: limit counts completions, syncs at start and end");

for (const p of ["src/lib/ai/rewrite.ts", "src/app/api/admin/reassessment/rewrite/route.ts", "src/app/api/admin/ai/route.ts", "src/app/api/admin/ai/bulk/route.ts", "src/app/api/admin/generation-failures/[id]/route.ts"])
  ok(!/batchable/.test(src(p)), `instant, never batched: ${p}`);

console.log(`PASS: model batch and caching — ${n} assertions`);
