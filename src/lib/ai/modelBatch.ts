/**
 * Scheduled model calls at half price, through the Message Batches API
 * (owner's spend review, Dec 2026).
 *
 * The automatic passes are not waited on by anyone, so their calls can go
 * through a batch, which bills every token at 50%. Same model, same prompt,
 * same effort: the picks are the same; only WHEN the answer arrives changes.
 *
 * How it works without changing any pass:
 *   1. A pass's generation runs inside withModelBatch(). Its first model call
 *      is queued here and a BatchPendingError ends the generation quietly:
 *      no attempt, no failure, no back-off. The fixture simply stays a target.
 *   2. syncModelBatches(), run at the start and end of every pass run, sends
 *      queued calls as one batch and stores finished answers.
 *   3. The pass's next run reaches the same call, finds the answer and carries
 *      on through exactly the checks an instant answer goes through. A second
 *      call in the same generation (a retry for a better price) repeats 1-3.
 *
 * Distribution can never drop: a call goes instant instead whenever kickoff is
 * near (BATCH_SYNC_LEAD_MS), a queued call has waited too long
 * (BATCH_PATIENCE_MS), or the batch failed. Admin, manual and rewrite calls
 * never come here. MODEL_BATCH_MODE=off turns the whole thing off.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const H = 3_600_000;
/** Only a match at least this far away is queued; nearer ones are called instantly. */
export const BATCH_MIN_LEAD_MS = 6 * H;
/** A queued call goes instant once kickoff is this close. */
export const BATCH_SYNC_LEAD_MS = 3 * H;
/** A queued call that has waited this long goes instant. */
export const BATCH_PATIENCE_MS = 2 * H;
/** A finished answer is used for this long; older, the call is asked again. */
export const BATCH_RESULT_TTL_MS = 12 * H;

export function modelBatchMode(): "on" | "off" {
  return process.env.MODEL_BATCH_MODE === "off" ? "off" : "on";
}

/**
 * Extra targets a pass looks at per run. A fixture waiting on its batch answer
 * does not count toward the run's limit, so a pass still completes as many
 * fixtures per run as before; the extra ones are only queued (no cost until
 * the batch runs) and every daily cap still bounds them.
 */
export const BATCH_LOOKAHEAD = 6;
export const batchLookahead = (): number => (modelBatchMode() === "on" ? BATCH_LOOKAHEAD : 0);

export class BatchPendingError extends Error {
  constructor(readonly key: string, readonly state: "queued" | "waiting") {
    super(state === "queued" ? "Model call queued for the next batch; collected on a later run" : "Waiting for the batch answer; collected on a later run");
    this.name = "BatchPendingError";
  }
}
export const isBatchPending = (e: unknown): boolean => (e as { name?: string } | null)?.name === "BatchPendingError";

/** The logical call a generation makes, stable across runs. Pure. */
export function batchKeyFor(input: {
  intent?: string | null; fixtureApiId?: number | null; homeTeamApiId?: number | null; awayTeamApiId?: number | null;
  kickoff: string | Date; categories?: readonly string[]; comboCategories?: readonly string[] | null;
}): string {
  const match = input.fixtureApiId != null ? `f${input.fixtureApiId}` : `t${input.homeTeamApiId ?? "?"}-${input.awayTeamApiId ?? "?"}`;
  const cats = [...(input.categories ?? [])].sort().join(",");
  const combo = input.comboCategories ? `+${[...input.comboCategories].sort().join(",")}` : "";
  return [input.intent ?? "SCHEDULED", match, new Date(input.kickoff).toISOString(), cats + combo].join("|");
}

/** Whether a generation for this kickoff may queue its calls. Pure. */
export function batchEligible(kickoff: Date | null, now: Date = new Date()): boolean {
  return modelBatchMode() === "on" && !!kickoff && kickoff.getTime() - now.getTime() >= BATCH_MIN_LEAD_MS;
}

const WAITING = new Set(["QUEUED", "SUBMITTING", "SUBMITTED", "COLLECTING"]);
export type BatchRowState = { status: string; createdAt: Date; completedAt: Date | null } | null;
export type BatchAction = "enqueue" | "wait" | "use" | "instant" | "requeue";

/** What to do with one call, given its row. Pure. */
export function decideBatchAction(row: BatchRowState, kickoff: Date | null, now: Date): BatchAction {
  const near = !kickoff || kickoff.getTime() - now.getTime() < BATCH_SYNC_LEAD_MS;
  if (!row) return near ? "instant" : "enqueue";
  if (row.status === "SUCCEEDED") return row.completedAt && now.getTime() - row.completedAt.getTime() <= BATCH_RESULT_TTL_MS ? "use" : near ? "instant" : "requeue";
  if (WAITING.has(row.status)) return near || now.getTime() - row.createdAt.getTime() > BATCH_PATIENCE_MS ? "instant" : "wait";
  if (row.status === "CONSUMED" || row.status === "ABANDONED") return near ? "instant" : "requeue";
  return "instant"; // FAILED, or anything unknown: never leave a pick waiting on a broken batch
}

type Scope = { base: string; kickoff: Date | null; calls: number; used: string[]; pending: boolean };
const als = new AsyncLocalStorage<Scope>();

/**
 * Runs one generation with its model calls batchable. When it ends for any
 * reason other than a pending batch, the answers it used are marked consumed,
 * so a later retry asks afresh instead of replaying the same answer.
 */
export async function withModelBatch<T>(base: string, kickoff: Date | null, fn: () => Promise<T>): Promise<T> {
  const scope: Scope = { base, kickoff, calls: 0, used: [], pending: false };
  try {
    return await als.run(scope, fn);
  } finally {
    if (!scope.pending && scope.used.length) {
      await prisma.modelBatchRequest.updateMany({ where: { key: { in: scope.used }, status: "SUCCEEDED" }, data: { status: "CONSUMED", consumedAt: new Date() } })
        .catch((e) => console.error("[model-batch] could not mark answers consumed", e));
    }
  }
}

type Params = Anthropic.Messages.MessageCreateParamsNonStreaming;
type StoredMessage = Anthropic.Message & { _via?: "instant" };

/**
 * The provider's model call. Outside a batch scope it is the instant call.
 * Inside one it returns a stored answer, queues the call (throwing
 * BatchPendingError), or falls back to the instant call. `batched` says whether
 * the answer was billed at the batch rate.
 */
export async function completeThroughBatch(params: Params, label: string, instant: () => Promise<Anthropic.Message>): Promise<{ message: Anthropic.Message; batched: boolean }> {
  const scope = als.getStore();
  if (!scope) return { message: await instant(), batched: false };
  const key = `${scope.base}#${++scope.calls}`;
  const now = new Date();
  const row = await prisma.modelBatchRequest.findUnique({ where: { key }, select: { status: true, createdAt: true, completedAt: true, result: true } });
  const action = decideBatchAction(row, scope.kickoff, now);

  if (action === "use") {
    scope.used.push(key);
    const message = row!.result as unknown as StoredMessage;
    return { message, batched: message._via !== "instant" };
  }
  if (action === "instant") {
    const message = await instant();
    // Kept so a later run of this same generation (waiting on its second call)
    // reuses this answer instead of paying for the first call again.
    const data = { status: "SUCCEEDED", params: params as any, label, kickoff: scope.kickoff, result: { ...message, _via: "instant" } as any, completedAt: new Date(), error: null, batchId: null, claim: null };
    await prisma.modelBatchRequest.upsert({ where: { key }, create: { key, ...data }, update: data })
      .catch((e) => console.error("[model-batch] could not keep an instant answer", e));
    scope.used.push(key);
    return { message, batched: false };
  }
  if (action === "enqueue") {
    await prisma.modelBatchRequest.create({ data: { key, params: params as any, label, kickoff: scope.kickoff } })
      .catch((e) => { if ((e as { code?: string })?.code !== "P2002") throw e; }); // another run queued it first
  } else if (action === "requeue") {
    await prisma.modelBatchRequest.update({ where: { key }, data: {
      status: "QUEUED", params: params as any, label, kickoff: scope.kickoff, result: Prisma.DbNull, error: null, batchId: null, claim: null,
      createdAt: now, submittedAt: null, completedAt: null, consumedAt: null,
    } });
  }
  scope.pending = true;
  throw new BatchPendingError(key, action === "wait" ? "waiting" : "queued");
}

type BatchClient = Pick<Anthropic["messages"]["batches"], "create" | "retrieve" | "results">;
let clientFactory: (() => BatchClient) | null = null;
/** Tests inject a fake batch client; production uses the SDK. */
export function setBatchClientForTests(f: (() => BatchClient) | null) { clientFactory = f; }
const batchClient = (): BatchClient => clientFactory?.() ?? new Anthropic({ timeout: 60_000, maxRetries: 1 }).messages.batches;

export type BatchSyncReport = { submitted: number; collected: number; failed: number; batchesOpen: number; error?: string };

/**
 * Sends queued calls as one batch and stores the answers of finished batches.
 * Safe to run concurrently: rows are claimed with a token before any call.
 */
export async function syncModelBatches(now: Date = new Date()): Promise<BatchSyncReport> {
  const report: BatchSyncReport = { submitted: 0, collected: 0, failed: 0, batchesOpen: 0 };
  if (!clientFactory && !process.env.ANTHROPIC_API_KEY) return report;
  try {
    const client = batchClient();
    // A run killed mid-step leaves its claim behind: release it after 10 minutes.
    const stale = new Date(now.getTime() - 10 * 60_000);
    await prisma.modelBatchRequest.updateMany({ where: { status: "SUBMITTING", submittedAt: { lt: stale } }, data: { status: "QUEUED", claim: null, submittedAt: null } });
    await prisma.modelBatchRequest.updateMany({ where: { status: "COLLECTING", completedAt: { lt: stale } }, data: { status: "SUBMITTED", claim: null, completedAt: null } });

    const token = randomUUID();
    const claimed = await prisma.modelBatchRequest.updateMany({ where: { status: "QUEUED" }, data: { status: "SUBMITTING", claim: token, submittedAt: now } });
    if (claimed.count) {
      const rows = await prisma.modelBatchRequest.findMany({ where: { claim: token, status: "SUBMITTING" }, select: { id: true, params: true } });
      try {
        const batch = await client.create({ requests: rows.map((r) => ({ custom_id: r.id, params: r.params as unknown as Params })) });
        await prisma.modelBatchRequest.updateMany({ where: { claim: token, status: "SUBMITTING" }, data: { status: "SUBMITTED", batchId: batch.id } });
        report.submitted = rows.length;
      } catch (e) {
        await prisma.modelBatchRequest.updateMany({ where: { claim: token, status: "SUBMITTING" }, data: { status: "QUEUED", claim: null, submittedAt: null, error: String((e as Error)?.message ?? e).slice(0, 300) } });
        throw e;
      }
    }

    const open = await prisma.modelBatchRequest.findMany({ where: { status: "SUBMITTED", batchId: { not: null } }, distinct: ["batchId"], select: { batchId: true } });
    for (const { batchId } of open) {
      const batch = await client.retrieve(batchId!);
      if (batch.processing_status !== "ended") { report.batchesOpen++; continue; }
      const t2 = randomUUID();
      const got = await prisma.modelBatchRequest.updateMany({ where: { batchId, status: "SUBMITTED" }, data: { status: "COLLECTING", claim: t2, completedAt: now } });
      if (!got.count) continue;
      const mine = new Set((await prisma.modelBatchRequest.findMany({ where: { claim: t2, status: "COLLECTING" }, select: { id: true } })).map((r) => r.id));
      for await (const item of await client.results(batchId!)) {
        if (!mine.has(item.custom_id)) continue;
        if (item.result.type === "succeeded") {
          await prisma.modelBatchRequest.update({ where: { id: item.custom_id }, data: { status: "SUCCEEDED", result: item.result.message as any, completedAt: new Date(), claim: null } });
          report.collected++;
        } else {
          const why = item.result.type === "errored" ? `errored: ${JSON.stringify(item.result.error).slice(0, 250)}` : item.result.type;
          await prisma.modelBatchRequest.update({ where: { id: item.custom_id }, data: { status: "FAILED", error: why, claim: null } });
          report.failed++;
        }
      }
      const missing = await prisma.modelBatchRequest.updateMany({ where: { claim: t2, status: "COLLECTING" }, data: { status: "FAILED", error: "missing from batch results", claim: null } });
      report.failed += missing.count;
    }

    // Keep three days for the spend audit, then prune.
    await prisma.modelBatchRequest.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 72 * H) }, status: { notIn: [...WAITING] } } });
  } catch (e) {
    report.error = String((e as Error)?.message ?? e).slice(0, 300);
    console.error("[model-batch] sync failed", e);
  }
  return report;
}
