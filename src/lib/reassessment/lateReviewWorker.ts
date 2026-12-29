/**
 * Late-review worker: re-analyse stale early tips with fresh data.
 * Same pick -> refresh in place (copy, confidence, kickoff, evidence).
 * Changed pick -> private draft queue (REVIEW_REQUIRED + proposal); the
 * original stays exactly as published/pending until an admin republishes.
 * Bounded: MAX_LATE_REVIEWS_PER_RUN model calls, stale evidence only,
 * free picks only, quota floor shared with reassessment refresh.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getUsageSnapshot } from "@/lib/football/usage";
import { getFixturesByIds, withFootballCallFloor } from "@/lib/football/api-football";
import { buildGenerationDigest } from "@/lib/ai/generationContext";
import { buildStoredContext } from "@/lib/ai/context";
import { generatePredictionForFixture } from "@/lib/ai/analysis";
import { buildAnalysis } from "@/lib/predictionAnalysis";
import { deriveMarketAndPick, deriveOverUnderText, isValidSelection, type MarketType, type Selection } from "@/lib/markets";
import { proseViolations } from "@/lib/ai/proseGate";
import { resolveGenerationRisk } from "@/lib/ai/generationRisk";
import { REASSESSMENT_REFRESH_MIN_REMAINING } from "@/lib/reassessment/worker";
import {
  classifyLateReview, lateReviewEligible, lateReviewMode,
  MAX_LATE_REVIEWS_PER_RUN, type LateReviewDraft,
} from "@/lib/reassessment/lateReview";

export type LateReviewReport = {
  mode: string; checked: number; refreshed: number; queued: number;
  skipped: number; failures: string[]; summary: string;
};

export async function runLateReview(input: { now?: Date; limit?: number } = {}): Promise<LateReviewReport> {
  const now = input.now ?? new Date();
  const mode = lateReviewMode();
  const report: LateReviewReport = { mode, checked: 0, refreshed: 0, queued: 0, skipped: 0, failures: [], summary: "" };
  const finish = () => {
    report.summary = "Late review " + mode + ": checked " + report.checked + ", refreshed "
      + report.refreshed + ", queued " + report.queued + ", errors " + report.failures.length;
    return report;
  };
  if (mode === "off") return finish();
  if ((await getUsageSnapshot()).remaining <= REASSESSMENT_REFRESH_MIN_REMAINING) {
    report.skipped++; return finish();
  }
  const limit = Math.max(1, Math.min(MAX_LATE_REVIEWS_PER_RUN, Math.trunc(input.limit ?? MAX_LATE_REVIEWS_PER_RUN)));
  const horizon = new Date(now.getTime() + 72 * 3_600_000);
  const rows = await prisma.prediction.findMany({
    where: { status: { in: ["PUBLISHED", "PENDING_REVIEW"] }, kickoff: { gt: now, lte: horizon },
      fixtureApiId: { not: null }, aiJobId: { not: null } },
    include: { categories: true, reassessment: true, aiJob: { select: { createdAt: true } } },
    orderBy: [{ kickoff: "asc" }], take: 300,
  });
  const due = rows.filter(row => lateReviewEligible({
    status: row.status, kickoff: row.kickoff,
    evidenceAt: row.reassessment?.lastEvidenceAt ?? row.aiJob?.createdAt ?? row.createdAt,
    categories: row.categories.map(c => c.category), provenance: row.provenance, now,
    reassessmentStatus: row.reassessment?.status,
    hasProposal: !!row.reassessment?.proposedMarket,
  })).slice(0, limit);

  for (const row of due) {
    report.checked++;
    try {
      if (!row.kickoff || row.fixtureApiId == null || !row.homeTeamApiId || !row.awayTeamApiId || !row.leagueName) {
        report.skipped++; continue;
      }
      // Latest fixture state first: kickoff moves/postponements are data too.
      const fixtures = await withFootballCallFloor(REASSESSMENT_REFRESH_MIN_REMAINING,
        () => getFixturesByIds([row.fixtureApiId!])).catch(() => null);
      const fresh = fixtures?.[0];
      if (!fresh || ["PST", "CANC", "ABD", "SUSP"].includes(fresh.fixture.status.short)) {
        report.skipped++; continue; // monitoring flags these; never guess here
      }
      const kickoff = new Date(fresh.fixture.date);
      const { digest, sources } = await withFootballCallFloor(REASSESSMENT_REFRESH_MIN_REMAINING,
        () => buildGenerationDigest({
          home: row.homeTeam ?? "", away: row.awayTeam ?? "", league: row.leagueName!,
          kickoff: kickoff.toISOString(), homeApiId: row.homeTeamApiId,
          awayApiId: row.awayTeamApiId, leagueApiId: row.leagueApiId, round: null,
        }));
      if (sources.homeTeam === "missing" || sources.awayTeam === "missing") { report.skipped++; continue; }

      const riskRoute = resolveGenerationRisk(row.categories.map(c => c.category), row.leagueApiId);
      const { output } = await generatePredictionForFixture({
        digest, tiers: riskRoute.promptTiers, evidenceUpdate: true,
        directive: { instruction:
          "This fixture was first assessed days ago. Re-analyse it on the latest data above: "
          + "recent results, team news, availability and any kickoff change. Keep the same pick "
          + "only if the latest evidence still supports it; otherwise return the pick the latest "
          + "evidence supports best. Write fresh preview and reasoning from the latest data." },
        previousDraft: { matchPreview: row.matchPreview, reasoning: row.reasoning,
          pick: row.pick, confidence: row.confidence },
      });
      const top = output.predictions?.[0];
      if (!top || !isValidSelection(top.marketType, top.selection)
        || proseViolations({ reasoning: top.reasoning }).length) { report.skipped++; continue; }
      const draft: LateReviewDraft = {
        marketType: top.marketType, selection: top.selection, confidence: top.confidence,
        reasoning: top.reasoning, matchPreview: output.matchPreview ?? null,
        overUnderLine: top.overUnderLine ?? null, overUnderDirection: top.overUnderDirection ?? null,
      };
      const { outcome, reason } = classifyLateReview(row, draft);
      const evidence = buildStoredContext(digest) as unknown as Prisma.InputJsonValue;
      const before = { market: row.market, pick: row.pick, marketType: row.marketType,
        selection: row.selection, confidence: row.confidence, status: row.status };

      if (mode === "shadow") { report.skipped++; continue; }

      if (outcome === "REFRESH") {
        // Same selection: refresh data/copy only. Selection, categories and
        // publication state are untouched, so no admin review is needed.
        await prisma.$transaction(async tx => {
          await tx.prediction.update({ where: { id: row.id }, data: {
            reasoning: draft.reasoning, matchPreview: draft.matchPreview,
            confidence: draft.confidence, kickoff,
            ouLine: draft.overUnderLine, ouDirection: draft.overUnderDirection,
            overUnder: deriveOverUnderText(draft.overUnderLine, draft.overUnderDirection) ?? row.overUnder,
            analysisJson: buildAnalysis(output) as unknown as Prisma.InputJsonValue,
          } });
          await tx.predictionReassessment.upsert({
            where: { predictionId: row.id },
            create: { predictionId: row.id, status: "CURRENT", checkedAt: now,
              lastEvidence: evidence, lastEvidenceAt: now, summary: "Late review: " + reason },
            update: { status: "CURRENT", publicHold: false, checkedAt: now,
              lastEvidence: evidence, lastEvidenceAt: now, summary: "Late review: " + reason,
              proposedMarket: null, proposedSelection: Prisma.DbNull, proposedConfidence: null, lastError: null },
          });
          await tx.predictionRevision.create({ data: { predictionId: row.id, kind: "LATE_REFRESHED",
            publiclyVisible: false, reason, beforeJson: before as Prisma.InputJsonValue,
            afterJson: draft as unknown as Prisma.InputJsonValue } });
        });
        report.refreshed++;
      } else {
        // Changed pick: draft queue only. Original remains live/pending.
        const { pick } = deriveMarketAndPick(draft.marketType as MarketType, draft.selection as Selection,
          row.homeTeam ?? undefined, row.awayTeam ?? undefined, { market: "Other", pick: "" });
        await prisma.$transaction(async tx => {
          await tx.predictionReassessment.upsert({
            where: { predictionId: row.id },
            create: { predictionId: row.id, status: "REVIEW_REQUIRED", checkedAt: now,
              lastEvidence: evidence, lastEvidenceAt: now,
              proposedMarket: draft.marketType, proposedSelection: draft.selection as Prisma.InputJsonValue,
              proposedConfidence: draft.confidence,
              summary: "Late review draft: " + reason + " Proposed: " + pick + " (" + draft.confidence + "%)." },
            update: { status: "REVIEW_REQUIRED", publicHold: false, checkedAt: now,
              lastEvidence: evidence, lastEvidenceAt: now,
              proposedMarket: draft.marketType, proposedSelection: draft.selection as Prisma.InputJsonValue,
              proposedConfidence: draft.confidence,
              summary: "Late review draft: " + reason + " Proposed: " + pick + " (" + draft.confidence + "%).",
              lastError: null },
          });
          await tx.predictionRevision.create({ data: { predictionId: row.id, kind: "LATE_REVIEW_DRAFT",
            publiclyVisible: false, reason, beforeJson: before as Prisma.InputJsonValue,
            afterJson: draft as unknown as Prisma.InputJsonValue } });
        });
        report.queued++;
      }
    } catch (error) {
      report.failures.push(row.id + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return finish();
}
