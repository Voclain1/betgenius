/**
 * Runs the favoured-result pass (src/lib/favouredResultPass.ts).
 *
 * Its own lease (FAVOURED_LOCK_KEY), not the shared "generation-run" one: the
 * pass makes no API-Football calls, so it competes with no lane for quota, and
 * a slow model call here can never make ordinary, VIP/Premium, European or
 * early generation stand down. Two favoured runs never overlap.
 */
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { generateAndPersistPrediction } from "@/lib/ai/generate";
import { batchLookahead, isBatchPending, syncModelBatches } from "@/lib/ai/modelBatch";
import { withNoFootballApiCalls } from "@/lib/football/api-football";
import {
  FAVOURED_RESULT_INTENT, FAVOURED_PASS_RUN_LIMIT, backOffFavouredFixture, favouredMarkets, favouredPassMode, selectFavouredTargets, settleFavouredDraft,
  type FavouredPlan,
} from "@/lib/favouredResultPass";

const FAVOURED_LOCK_KEY = "favoured-pass-run";
const LEASE_TTL_MS = 4 * 60_000;

async function acquire(now: Date): Promise<string | null> {
  const holder = randomUUID();
  const expiresAt = new Date(now.getTime() + LEASE_TTL_MS);
  const rows = await prisma.$queryRaw<Array<{ holder: string }>>`
    INSERT INTO "AppLock" ("key", "holder", "acquiredAt", "expiresAt")
    VALUES (${FAVOURED_LOCK_KEY}, ${holder}, ${now}, ${expiresAt})
    ON CONFLICT ("key") DO UPDATE
      SET "holder" = EXCLUDED."holder", "acquiredAt" = EXCLUDED."acquiredAt", "expiresAt" = EXCLUDED."expiresAt"
      WHERE "AppLock"."expiresAt" <= ${now}
    RETURNING "holder"
  `;
  if (rows[0]?.holder !== holder) return null;
  await syncModelBatches(); // collect finished batch answers before planning
  return holder;
}
async function release(holder: string) {
  await syncModelBatches(); // send what this run queued now, not at the next run
  await prisma.$executeRaw`DELETE FROM "AppLock" WHERE "key" = ${FAVOURED_LOCK_KEY} AND "holder" = ${holder}`.catch(() => {});
}

export type FavouredRunReport = {
  ok: boolean; stoodDown: string | null; considered: number; skipped: FavouredPlan["skipped"]; spentTodayBefore: number;
  targets: Array<{ fixture: string; kickoff: string; league: string; sides: string[] }>;
  drafts: Array<{ fixture: string; pick: string; confidence: number; outcome: "published" | "held"; blocks: string[] }>;
  failures: Array<{ fixture: string; error: string }>;
  /** Queued for a half-price batch (src/lib/ai/modelBatch.ts); collected on a later run. */
  deferred: number;
  published: number; held: number; summary: string;
};

export async function runFavouredResultPass(opts: { authorId: string; now?: Date; limit?: number }): Promise<FavouredRunReport> {
  const now = opts.now ?? new Date();
  const report: FavouredRunReport = { ok: true, stoodDown: null, considered: 0, skipped: {}, spentTodayBefore: 0, targets: [], drafts: [], failures: [], deferred: 0, published: 0, held: 0, summary: "" };
  const done = (summary: string) => ({ ...report, summary });
  if (favouredPassMode() === "off") return done("FAVOURED_PASS_MODE=off");
  const holder = await acquire(now);
  if (!holder) return done("another favoured-pass run is in progress");
  try {
    const runLimit = Math.max(1, Math.min(2, opts.limit ?? FAVOURED_PASS_RUN_LIMIT));
    const plan = await selectFavouredTargets(now, runLimit + batchLookahead());
    let completed = 0; // fixtures waiting on a batch answer do not use the run's limit
    Object.assign(report, { stoodDown: plan.stoodDown, considered: plan.considered, skipped: plan.skipped, spentTodayBefore: plan.spentToday,
      targets: plan.targets.map((t) => ({ fixture: `${t.homeTeam} vs ${t.awayTeam}`, kickoff: t.kickoff.toISOString(), league: t.leagueName, sides: t.sides })) });
    for (const t of plan.targets) {
      if (completed >= runLimit) break;
      const label = `${t.homeTeam} vs ${t.awayTeam}`;
      const allowed = favouredMarkets(t.sides);
      try {
        // Cache-only evidence and odds: this pass never spends API-Football quota.
        const { predictions } = await withNoFootballApiCalls(() => generateAndPersistPrediction({ batchable: true,
          home: t.homeTeam, away: t.awayTeam, league: t.leagueName, leagueApiId: t.leagueApiId,
          kickoff: t.kickoff.toISOString(), round: t.round,
          categories: ["FEATURED"], intent: FAVOURED_RESULT_INTENT, authorId: opts.authorId,
          homeTeamApiId: t.homeTeamApiId, awayTeamApiId: t.awayTeamApiId, fixtureApiId: t.fixtureApiId,
          allowedMarkets: allowed, cacheOnlyEvidence: true,
        }));
        completed++;
        for (const p of predictions) {
          const settled = await settleFavouredDraft(p.id, opts.authorId, allowed, new Date());
          report[settled.outcome]++;
          report.drafts.push({ fixture: label, pick: p.pick, confidence: p.confidence, outcome: settled.outcome, blocks: settled.blocks });
        }
      } catch (err: any) {
        if (isBatchPending(err)) { report.deferred++; continue; }
        completed++;
        // Not rejected: the fixture is retried on a later run.
        await backOffFavouredFixture(t.fixtureApiId, now);
        report.failures.push({ fixture: label, error: String(err?.message ?? err).slice(0, 300) });
      }
    }
    return done(plan.stoodDown ?? `favoured pass: ${plan.targets.length} fixture(s), ${report.published} published, ${report.held} held for review, ${report.failures.length} to retry${report.deferred ? `, ${report.deferred} waiting for a batch answer` : ""}`);
  } finally {
    await release(holder);
  }
}
