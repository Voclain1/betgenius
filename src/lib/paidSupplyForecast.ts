/**
 * Paid supply forecast + day-ahead admin alerts (metals, 24 Dec 2026).
 *
 * Owner rule: alert admin days ahead, at least a day ahead — never discover
 * an empty Premium feed on the morning subscribers do. This forecasts the
 * next three Lagos kickoff days (published by metal, retained review
 * candidates awaiting a decision, covered fixtures) and raises an alert
 * when TOMORROW or the day after projects below target, or when retained
 * survivors/Bronze candidates are waiting on a human inside 48h.
 * Pure assessment + one read-only loader. Sending lives in paidOpsAlert.
 */
import { prisma } from "@/lib/prisma";
import { lagosDateKey, lagosDayBounds } from "@/lib/lagosDate";
import { PAID_REVIEW_PROVENANCE } from "@/lib/paidOnly";
import { metalOf, paidMetalsEnabled, type PaidMetal } from "@/lib/paidMetals";

export type PaidDayForecast = {
  day: string;
  /** Whole days from today (Lagos): 0 today, 1 tomorrow, 2 day after. */
  offset: number;
  publishedVip: number;
  publishedPremium: number;
  byMetal: Record<PaidMetal, number>;
  /** Retained survivors + Bronze candidates awaiting admin decision. */
  awaitingReview: number;
  coveredFixtures: number;
};

export type SupplyAlert = { key: string; day: string; cause: string; detail: string };

export function supplyTargets(env: Record<string, string | undefined> = process.env): { vip: number; premium: number } {
  const n = (k: string, d: number) => { const v = Number(env[k]); return Number.isInteger(v) && v >= 0 ? v : d; };
  return { vip: n("PAID_SUPPLY_VIP_TARGET", 4), premium: n("PAID_SUPPLY_PREMIUM_TARGET", 3) };
}

/** Pure: which day-ahead alerts a forecast calls for. Today is reported, tomorrow+ alerted. */
export function supplyAlertsDue(forecast: readonly PaidDayForecast[], env: Record<string, string | undefined> = process.env): SupplyAlert[] {
  if (!paidMetalsEnabled(env)) return [];
  const t = supplyTargets(env);
  const out: SupplyAlert[] = [];
  for (const d of forecast) {
    if (d.offset >= 1 && (d.publishedVip < t.vip || d.publishedPremium < t.premium)) {
      out.push({
        key: `${d.day}:SUPPLY_LOW_AHEAD`,
        day: d.day,
        cause: "SUPPLY_LOW_AHEAD",
        detail: `${d.day} projects VIP ${d.publishedVip} / Premium ${d.publishedPremium} published (targets ${t.vip}/${t.premium}), `
          + `metals Platinum ${d.byMetal.PLATINUM} Gold ${d.byMetal.GOLD} Silver ${d.byMetal.SILVER} Bronze ${d.byMetal.BRONZE}, `
          + `${d.awaitingReview} retained candidate(s) awaiting review, ${d.coveredFixtures} covered fixture(s). `
          + `Review candidates in /admin/review now — this is the day-ahead warning.`,
      });
    }
    if (d.offset <= 2 && d.awaitingReview > 0 && d.publishedPremium < t.premium) {
      out.push({
        key: `${d.day}:CANDIDATES_WAITING`,
        day: d.day,
        cause: "CANDIDATES_WAITING",
        detail: `${d.awaitingReview} retained paid candidate(s) for ${d.day} await an admin decision while Premium sits at ${d.publishedPremium}. Approve or reject in /admin/review.`,
      });
    }
  }
  return out;
}

export async function loadPaidSupplyForecast(now: Date = new Date()): Promise<PaidDayForecast[]> {
  const start = lagosDayBounds(0, now).start;
  const end = lagosDayBounds(2, now).end;
  const [published, awaiting, ledger] = await Promise.all([
    prisma.prediction.findMany({
      where: { status: "PUBLISHED", kickoff: { gte: start, lt: end }, categories: { some: { category: { in: ["VIP", "PREMIUM"] } } } },
      select: { kickoff: true, confidence: true, provenance: true, marketConfirmation: true, categories: { select: { category: true } } },
    }),
    prisma.prediction.findMany({
      where: { status: "PENDING_REVIEW", provenance: PAID_REVIEW_PROVENANCE, kickoff: { gte: start, lt: end } },
      select: { kickoff: true },
    }),
    prisma.generationAttempt.findMany({
      where: { status: "SUCCEEDED", kickoff: { gte: start, lt: end } },
      select: { kickoff: true, matchKey: true },
    }),
  ]);
  const out: PaidDayForecast[] = [];
  for (let offset = 0; offset <= 2; offset++) {
    const b = lagosDayBounds(offset, now);
    const inDay = (d: Date | null) => !!d && d >= b.start && d < b.end;
    const rows = published.filter((r) => inDay(r.kickoff));
    const byMetal: Record<PaidMetal, number> = { PLATINUM: 0, GOLD: 0, SILVER: 0, BRONZE: 0 };
    for (const r of rows) { const m = metalOf(r); if (m) byMetal[m]++; }
    out.push({
      day: lagosDateKey(b.start),
      offset,
      publishedVip: rows.filter((r) => r.categories.some((c) => c.category === "VIP")).length,
      publishedPremium: rows.filter((r) => r.categories.some((c) => c.category === "PREMIUM")).length,
      byMetal,
      awaitingReview: awaiting.filter((r) => inDay(r.kickoff)).length,
      coveredFixtures: new Set(ledger.filter((l) => inDay(l.kickoff)).map((l) => l.matchKey)).size,
    });
  }
  return out;
}
