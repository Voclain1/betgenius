import { prisma } from "./prisma";
import { discoveryAccessWhere } from "./predictionVisibility";
import type { Entitlement } from "./entitlement";
import {
  PERFORMANCE_CAP,
  performanceBounds,
  type PerformanceFilter,
  type PerformanceRow,
} from "./performanceTransparency";
export const PERFORMANCE_SELECT = {
  id: true,
  fixtureApiId: true,
  fixtureId: true,
  homeTeam: true,
  awayTeam: true,
  leagueName: true,
  leagueApiId: true,
  kickoff: true,
  publishedAt: true,
  settledAt: true,
  outcome: true,
  marketType: true,
  selection: true,
  market: true,
  pick: true,
  category: true,
  categories: { select: { category: true } },
  provenance: true,
  finalHomeScore: true,
  finalAwayScore: true,
  marketConfirmation: true,
  rewriteCount: true,
  matchSlugKey: true,
} as const;
export async function loadPerformance(
  f: PerformanceFilter,
  viewer: Entitlement,
  now = new Date(),
) {
  const bounds = performanceBounds(f.months, now);
  const rows = await prisma.prediction.findMany({
    where: {
      AND: [
        discoveryAccessWhere(viewer),
        {
          status: "PUBLISHED",
          marketType: { not: "CORRECT_SCORE" },
          publishedAt: { gte: bounds.start, lt: bounds.end },
          kickoff: { gte: bounds.start, lt: bounds.end },
        },
      ],
    },
    select: PERFORMANCE_SELECT,
    // Latest first, so the cap keeps the most recent predictions. The
    // previous ascending order silently dropped the newest records
    // whenever a period held more than PERFORMANCE_CAP rows.
    orderBy: [{ kickoff: "desc" }, { id: "desc" }],
    take: PERFORMANCE_CAP + 1,
  });
  const capped = rows.slice(0, PERFORMANCE_CAP) as PerformanceRow[];
  return {
    rows: await attachEntryCaptures(capped),
    truncated: rows.length > PERFORMANCE_CAP,
    bounds,
  };
}
export async function loadPerformanceRecord(id: string, viewer: Entitlement) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id)) return null;
  return prisma.prediction.findFirst({
    where: {
      AND: [
        discoveryAccessWhere(viewer),
        { id, status: "PUBLISHED", marketType: { not: "CORRECT_SCORE" }, publishedAt: { not: null } },
      ],
    },
    select: PERFORMANCE_SELECT,
  });
}

/**
 * Attach ENTRY odds captures (PredictionOddsCapture) to track-record rows.
 * There is no Prisma relation on the capture table, so this is a separate
 * lookup by predictionId. CLOSING rows are never read here: closing odds
 * must not stand in for the price at publication. If the capture table is
 * unavailable the record still renders, with coverage honestly at zero —
 * a missing table must never break or inflate the public record.
 */
export async function attachEntryCaptures(
  rows: PerformanceRow[],
): Promise<PerformanceRow[]> {
  if (!rows.length) return rows;
  try {
    const captures = await prisma.predictionOddsCapture.findMany({
      where: { kind: "ENTRY", predictionId: { in: rows.map((r) => r.id) } },
      select: {
        predictionId: true,
        odds: true,
        capturedAt: true,
        bookmakerCount: true,
      },
    });
    if (!captures.length) return rows;
    const byId = new Map(captures.map((c) => [c.predictionId, c]));
    return rows.map((r) => {
      const c = byId.get(r.id);
      return c
        ? {
            ...r,
            entryCapture: {
              odds: c.odds,
              capturedAt: c.capturedAt,
              bookmakerCount: c.bookmakerCount,
            },
          }
        : r;
    });
  } catch {
    return rows;
  }
}
