/**
 * Track-record verification: result checks and odds checks are separate.
 *
 * WHAT THIS PROTECTS. The public record showed thousands of finished
 * predictions and zero checked wins/losses because result verification
 * also required a historical odds snapshot that older picks cannot have,
 * the 5,000 cap kept the oldest rows, and duplicate exclusion grouped by
 * market family alone. Each property is pinned here with synthetic rows.
 *
 * Run: npx tsx scripts/check-performance-transparency.ts
 */
export {};
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  performanceSummary,
  performanceBreakdown,
  performanceBounds,
  settlementVerified,
  oddsVerified,
  exclusionReasons,
  duplicateIds,
  PERFORMANCE_CAP,
  type PerformanceRow,
} from "../src/lib/performanceTransparency";

let checks = 0;
const eq = (a: unknown, b: unknown) => {
  assert.deepEqual(a, b);
  checks++;
};
const ok = (a: unknown) => {
  assert.ok(a);
  checks++;
};

const now = new Date("2026-12-13T21:00:00Z");
const kickoff = new Date("2026-12-10T20:00:00Z");
const published = new Date("2026-12-10T10:00:00Z");
const base: PerformanceRow = {
  id: "synthetic-1",
  fixtureApiId: 1,
  fixtureId: null,
  homeTeam: "Synthetic Home",
  awayTeam: "Synthetic Away",
  leagueName: "Synthetic League",
  leagueApiId: 1,
  kickoff,
  publishedAt: published,
  settledAt: new Date("2026-12-10T23:00:00Z"),
  outcome: "WON",
  marketType: "BTTS",
  selection: { value: "YES" },
  market: "Both teams to score",
  pick: "Yes",
  category: "FEATURED",
  categories: [{ category: "FEATURED" }],
  provenance: "STANDARD_CURATED",
  finalHomeScore: 2,
  finalAwayScore: 1,
  marketConfirmation: {
    publicationQuoteEvidence: {
      evidenceKind: "PUBLICATION_INDICATIVE",
      entryPrice: 2,
      entryPriceBasis: "BOOKMAKER_MEDIAN_INDICATIVE",
      entryQuoteSelection: { market: "Both Teams Score", value: "Yes" },
      entryBookmakers: 1,
      entryQuoteSources: [{ bookmaker: "Synthetic Bookmaker", odd: 2 }],
      quoteFetchedAt: new Date(+published - 60000).toISOString(),
      confirmedAt: published.toISOString(),
    },
  },
  rewriteCount: 0,
  matchSlugKey: "synthetic",
};

// Checked win/loss/void with confirmed odds.
ok(settlementVerified(base, now));
ok(oddsVerified(base, now));
const lost = { ...base, id: "lost", fixtureApiId: 2, outcome: "LOST", finalAwayScore: 0 };
ok(settlementVerified(lost, now));
const voidRow = {
  ...base, id: "void", fixtureApiId: 3, outcome: "VOID",
  marketType: "OVER_UNDER", selection: { line: 2, direction: "OVER" },
  finalHomeScore: 1, finalAwayScore: 1, marketConfirmation: null,
};
ok(settlementVerified(voidRow, now));

// The core regression: no odds snapshot (the older-pick population) still
// checks the result; only estimated returns exclude it.
const noOdds = { ...base, marketConfirmation: null };
ok(settlementVerified(noOdds, now));
eq(oddsVerified(noOdds, now), false);
let s = performanceSummary([noOdds], now);
eq([s.verified, s.decided, s.won, s.eligible], [1, 1, 1, 0]);
eq(s.exclusionReasonCounts.MISSING_ODDS_SNAPSHOT, 1);
// Mismatched odds and rewrites behave the same way.
const snap = (base.marketConfirmation as any).publicationQuoteEvidence;
const mismatched = {
  ...base,
  marketConfirmation: {
    publicationQuoteEvidence: {
      ...snap,
      entryQuoteSelection: { market: "Both Teams Score", value: "No" },
    },
  },
};
ok(settlementVerified(mismatched, now));
eq(performanceSummary([mismatched], now).eligible, 0);
const rewritten = { ...base, rewriteCount: 1 };
ok(settlementVerified(rewritten, now));
eq(performanceSummary([rewritten], now).exclusionReasonCounts.REWRITTEN, 1);

// Result integrity is not weakened.
eq(settlementVerified({ ...base, publishedAt: kickoff }, now), false);
ok(exclusionReasons({ ...base, publishedAt: kickoff }, { now }).includes("PUBLISHED_AFTER_KICKOFF"));
eq(settlementVerified({ ...base, finalAwayScore: 0 }, now), false); // score disagrees with WON
ok(exclusionReasons({ ...base, finalAwayScore: 0 }, { now }).includes("SCORE_DISAGREEMENT"));
eq(settlementVerified({ ...base, finalHomeScore: null }, now), false);
ok(exclusionReasons({ ...base, finalHomeScore: null }, { now }).includes("MISSING_FINAL_SCORE"));
const quarter = {
  ...base, marketType: "OVER_UNDER",
  selection: { line: 2.25, direction: "OVER" }, outcome: "LOST",
  finalHomeScore: 1, finalAwayScore: 1, marketConfirmation: null,
};
eq(settlementVerified(quarter, now), false);
ok(exclusionReasons(quarter, { now }).includes("QUARTER_LINE"));

// Duplicates: true repeats excluded, distinct selections stay checkable.
eq(duplicateIds([base, { ...base, id: "repeat" }]).size, 2);
const over15 = {
  ...base, id: "over15", marketType: "OVER_UNDER",
  selection: { line: 1.5, direction: "OVER" }, marketConfirmation: null,
};
const over25 = { ...over15, id: "over25", selection: { line: 2.5, direction: "OVER" } };
eq(duplicateIds([over15, over25]).size, 0);
s = performanceSummary([over15, over25], now);
eq([s.verified, s.duplicates], [2, 0]);
s = performanceSummary([base, { ...base, id: "repeat" }], now);
eq([s.verified, s.duplicates], [0, 2]);
eq(s.exclusionReasonCounts.DUPLICATE, 2);
// Selection key order does not create a false distinct pick.
eq(
  duplicateIds([
    { ...over15, id: "over15-reordered", selection: { direction: "OVER", line: 1.5 } },
    over15,
  ]).size,
  2,
);

// Thresholds: 20 checked decided for a rate. Returns need the clean
// series from 1 Jan 2027 at >=80% coverage and n>=100 (check-odds-coverage).
// A no-odds population can now state a win rate without stating returns.
const rows = Array.from({ length: 20 }, (_, i) => ({
  ...base,
  id: `r${i}`,
  fixtureApiId: 100 + i,
  kickoff: new Date(+kickoff + i * 1000),
  outcome: i < 12 ? "WON" : "LOST",
  finalAwayScore: i < 12 ? 1 : 0,
  marketConfirmation: null,
}));
s = performanceSummary(rows, now);
eq([s.decided, s.rate, s.eligible, s.roi], [20, 0.6, 0, null]);
eq(performanceSummary(rows.slice(0, 19), now).rate, null);
const withOdds = rows.map((r) => ({ ...r, marketConfirmation: base.marketConfirmation }));
s = performanceSummary(withOdds, now);
// Dec 2026 picks predate the clean series: checked, but no return figure.
eq([s.seriesVerified, s.eligible, s.roi, s.units], [0, 0, null, null]);

// Breakdowns inherit the same separation, across category/market/league/month.
eq(performanceBreakdown(rows, "category", now)[0].rate, 0.6);
eq(performanceBreakdown(rows, "marketType", now)[0].decided, 20);
eq(performanceBreakdown(rows, "leagueName", now)[0].verified, 20);
eq(performanceBreakdown(rows, "month", now)[0].label, "2026-12");

// Lagos boundaries: bounds start at Lagos midnight; month grouping is Lagos.
eq(performanceBounds(3, now).start.toISOString(), "2026-09-30T23:00:00.000Z");
const lagosEdge = {
  ...base, id: "edge", fixtureApiId: 999,
  kickoff: new Date("2026-11-30T23:30:00Z"), // 1 Dec 00:30 in Lagos
  publishedAt: new Date("2026-11-30T10:00:00Z"),
  settledAt: new Date("2026-12-01T02:00:00Z"),
  marketConfirmation: null,
};
eq(performanceBreakdown([lagosEdge], "month", now)[0].label, "2026-12");

// Cap ordering is pinned at the query: latest first, truncation disclosed.
const data = readFileSync(join(__dirname, "..", "src/lib/performanceData.ts"), "utf8");
ok(data.includes('orderBy: [{ kickoff: "desc" }, { id: "desc" }]'));
ok(data.includes("take: PERFORMANCE_CAP + 1"));
eq(PERFORMANCE_CAP, 5000);
// With more than the cap in a period, desc order keeps the newest rows.
const many = Array.from({ length: PERFORMANCE_CAP + 5 }, (_, i) => i);
const keptDesc = [...many].sort((a, b) => b - a).slice(0, PERFORMANCE_CAP);
eq([keptDesc[0], keptDesc[keptDesc.length - 1]], [PERFORMANCE_CAP + 4, 5]);

// Dashboard copy states the separation and the most-recent cap honestly.
const dash = readFileSync(
  join(__dirname, "..", "src/components/PerformanceDashboard.tsx"),
  "utf8",
);
ok(dash.includes("most recent 5,000 predictions"));
ok(dash.includes("additionally required for Estimated Returns only"));
ok(dash.includes("same match, market and selection"));
ok(!dash.includes("matching choice and odds recorded"));
ok(!/\bAI(?:-assisted|-powered)?\b/.test(dash));

console.log(
  `Performance transparency: ${checks} verification, duplicate, ordering and copy assertions passed`,
);
