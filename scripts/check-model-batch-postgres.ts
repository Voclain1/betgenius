/**
 * Half-price batch calls against a disposable PostgreSQL, with a fake batch
 * client: queue -> submit -> collect -> use, a generation that needs a second
 * call, a failed batch falling back to an instant call, the patience and
 * near-kickoff fallbacks, and two syncs racing without double-submitting.
 * Refuses to run anywhere but the local CI database.
 */
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import {
  completeThroughBatch, isBatchPending, setBatchClientForTests, syncModelBatches, withModelBatch, BATCH_PATIENCE_MS,
} from "../src/lib/ai/modelBatch";

const H = 3_600_000;
let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };

type Req = { custom_id: string; params: any };
const batches = new Map<string, { requests: Req[]; ended: boolean; fail?: boolean }>();
let creates = 0;
setBatchClientForTests(() => ({
  create: (async (body: { requests: Req[] }) => {
    creates++;
    await new Promise((r) => setTimeout(r, 30)); // a slow API call, so racing syncs overlap
    const id = `batch_${creates}`;
    batches.set(id, { requests: body.requests, ended: false });
    return { id };
  }) as any,
  retrieve: (async (id: string) => ({ id, processing_status: batches.get(id)!.ended ? "ended" : "in_progress" })) as any,
  results: (async (id: string) => {
    const b = batches.get(id)!;
    return (async function* () {
      for (const r of b.requests) {
        yield b.fail
          ? { custom_id: r.custom_id, result: { type: "errored", error: { type: "overloaded_error" } } }
          : { custom_id: r.custom_id, result: { type: "succeeded", message: answer(`batch:${r.params.messages[0].content}`) } };
      }
    })();
  }) as any,
}));

function answer(text: string) {
  return { id: "msg", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", stop_sequence: null,
    content: [{ type: "text", text }], usage: { input_tokens: 10, output_tokens: 20 } } as any;
}
const params = (user: string) => ({ model: "claude-haiku-5-5", max_tokens: 16000, system: "s", messages: [{ role: "user" as const, content: user }] });
let instantCalls = 0;
const instant = (user: string) => async () => { instantCalls++; return answer(`instant:${user}`); };
const call = (user: string) => completeThroughBatch(params(user), "CI v Test", instant(user));
const text = (m: any) => m.content[0].text as string;
const status = async (key: string) => (await prisma.modelBatchRequest.findUnique({ where: { key } }))?.status;
const endAll = () => { for (const b of batches.values()) b.ended = true; };

async function main() {
  if (process.env.BETGENIUS_DISPOSABLE_PG !== "yes" || !process.env.DATABASE_URL?.includes("127.0.0.1:5432/betgenius_paid_ci"))
    throw new Error("Refusing model-batch integration test outside disposable local CI PostgreSQL");
  const far = new Date(Date.now() + 30 * H);
  const base = `CI|f${Date.now()}`;
  try {
    // 1. First run: queued, generation ends quietly.
    await assert.rejects(() => withModelBatch(`${base}|a`, far, () => call("one")), (e) => isBatchPending(e));
    ok(await status(`${base}|a#1`) === "QUEUED", "first run queues the call");
    ok(instantCalls === 0, "...and pays for nothing yet");

    // 2. Sync: submitted; a second run while it runs just waits.
    const s1 = await syncModelBatches();
    ok(s1.submitted === 1 && await status(`${base}|a#1`) === "SUBMITTED", "sync sends the queue as one batch");
    await assert.rejects(() => withModelBatch(`${base}|a`, far, () => call("one")), (e) => isBatchPending(e));
    ok(instantCalls === 0, "a run during the batch waits, no instant call");

    // 3. Batch ends: collected, then the next run uses the answer and marks it consumed.
    endAll();
    const s2 = await syncModelBatches();
    ok(s2.collected === 1 && await status(`${base}|a#1`) === "SUCCEEDED", "a finished batch is collected");
    const used = await withModelBatch(`${base}|a`, far, () => call("one"));
    ok(text(used.message) === "batch:one" && used.batched, "the next run uses the batch answer, billed as batch");
    ok(await status(`${base}|a#1`) === "CONSUMED", "...and the answer is not replayed later");

    // 4. A generation that needs a second call: the first answer is kept until the second arrives.
    const two = () => withModelBatch(`${base}|b`, far, async () => { await call("first"); return call("second"); });
    await assert.rejects(two, (e) => isBatchPending(e));
    await syncModelBatches(); endAll(); await syncModelBatches();
    await assert.rejects(two, (e) => isBatchPending(e)); // first used, second queued
    ok(await status(`${base}|b#1`) === "SUCCEEDED" && await status(`${base}|b#2`) === "QUEUED", "first answer kept while the second call waits");
    await syncModelBatches(); endAll(); await syncModelBatches();
    const r2 = await two();
    ok(text(r2.message) === "batch:second" && await status(`${base}|b#1`) === "CONSUMED" && await status(`${base}|b#2`) === "CONSUMED", "both calls answered by batch, both consumed");

    // 5. A failed batch falls back to an instant call, kept for a repeat run.
    await assert.rejects(() => withModelBatch(`${base}|c`, far, () => call("c")), (e) => isBatchPending(e));
    await syncModelBatches();
    for (const b of batches.values()) if (!b.ended) { b.fail = true; b.ended = true; }
    const s3 = await syncModelBatches();
    ok(s3.failed === 1 && await status(`${base}|c#1`) === "FAILED", "an errored request is marked failed");
    const r3 = await withModelBatch(`${base}|c`, far, () => call("c"));
    ok(text(r3.message) === "instant:c" && !r3.batched && instantCalls === 1, "failed batch: answered instantly");

    // 6. Waited too long: instant.
    await assert.rejects(() => withModelBatch(`${base}|d`, far, () => call("d")), (e) => isBatchPending(e));
    await prisma.modelBatchRequest.update({ where: { key: `${base}|d#1` }, data: { createdAt: new Date(Date.now() - BATCH_PATIENCE_MS - 60_000) } });
    const r4 = await withModelBatch(`${base}|d`, far, () => call("d"));
    ok(text(r4.message) === "instant:d" && instantCalls === 2, "a call waiting past its patience goes instant");

    // 7. Kickoff near: never queued.
    const r5 = await withModelBatch(`${base}|e`, new Date(Date.now() + 2 * H), () => call("e"));
    ok(text(r5.message) === "instant:e" && instantCalls === 3, "near kickoff: instant, never queued");

    // 8. Outside a batch scope (admin, rewrites): always instant.
    const r6 = await call("admin");
    ok(text(r6.message) === "instant:admin" && !r6.batched && instantCalls === 4, "no scope: instant");

    // 9. Two syncs racing: one batch, not two.
    await assert.rejects(() => withModelBatch(`${base}|f`, far, () => call("f")), (e) => isBatchPending(e));
    const before = creates;
    await Promise.all([syncModelBatches(), syncModelBatches()]);
    ok(creates === before + 1, "racing syncs submit the queue once");

    console.log(`PASS: model batch (queue, collect, use, fallbacks, races) against PostgreSQL — ${n} assertions`);
  } finally {
    await prisma.modelBatchRequest.deleteMany({ where: { key: { startsWith: base } } });
    setBatchClientForTests(null);
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
