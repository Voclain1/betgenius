/**
 * Odds-capture -> track-record wiring + coverage audit.
 * ENTRY captures count as confirmed odds at publication only inside the
 * 3h sweep window and before kickoff; closing/later odds never substitute.
 * Average/median entry odds and coverage publish per slice; returns
 * publish only at coverage >= 80% and n >= 100, clean series from
 * 1 Jan 2027 (Africa/Lagos). Pre-series history is never backfilled.
 * Run: npx tsx scripts/check-odds-coverage.ts
 */
export {};
import assert from "node:assert/strict";
import {
  performanceSummary,
  performanceBreakdown,
  confirmedEntryOdds,
  seriesEntryOdds,
  type PerformanceRow,
} from "../src/lib/performanceTransparency";
let checks = 0;
const eq = (a: unknown, b: unknown) => { assert.deepEqual(a, b); checks++; };
const ok = (a: unknown) => { assert.ok(a); checks++; };

const now = new Date("2027-03-01T12:00:00Z");
function row(i: number, over: Partial<PerformanceRow> = {}): PerformanceRow {
  const publishedAt = new Date("2027-01-10T10:00:00Z");
  const kickoff = new Date("2027-01-10T20:00:00Z");
  return {
    id: `r${i}`, fixtureApiId: 1000 + i, fixtureId: null,
    homeTeam: "Home", awayTeam: "Away", leagueName: "League", leagueApiId: 1,
    kickoff, publishedAt, settledAt: new Date("2027-01-10T23:00:00Z"),
    outcome: "WON", marketType: "BTTS", selection: { value: "YES" },
    market: "Both teams to score", pick: "Yes", category: "BANKER",
    categories: [{ category: "BANKER" }], provenance: null,
    finalHomeScore: 2, finalAwayScore: 1, marketConfirmation: null,
    rewriteCount: 0, matchSlugKey: null,
    entryCapture: { odds: 2, capturedAt: new Date(+publishedAt + 60000), bookmakerCount: 3 },
    ...over,
  };
}
// Capture validation: window, kickoff, rewrite, sanity.
eq(confirmedEntryOdds(row(1)), 2);
eq(confirmedEntryOdds(row(1, { entryCapture: { odds: 2, capturedAt: new Date("2027-01-10T13:00:01Z"), bookmakerCount: 3 } })), null); // >3h
eq(confirmedEntryOdds(row(1, { entryCapture: { odds: 2, capturedAt: new Date("2027-01-10T20:00:00Z"), bookmakerCount: 3 } })), null); // at kickoff
eq(confirmedEntryOdds(row(1, { entryCapture: { odds: 1, capturedAt: new Date("2027-01-10T10:01:00Z"), bookmakerCount: 3 } })), null);
eq(confirmedEntryOdds(row(1, { rewriteCount: 1 })), null);
eq(confirmedEntryOdds(row(1, { entryCapture: null })), null);
// Clean series: a Dec 2026 pick with a capture is not series evidence.
const dec = row(2, {
  publishedAt: new Date("2026-12-30T10:00:00Z"), kickoff: new Date("2026-12-30T20:00:00Z"),
  settledAt: new Date("2026-12-30T23:00:00Z"),
  entryCapture: { odds: 2, capturedAt: new Date("2026-12-30T10:01:00Z"), bookmakerCount: 3 },
});
eq(confirmedEntryOdds(dec), 2);
eq(seriesEntryOdds(dec), null);
let s = performanceSummary([dec], now);
eq([s.verified, s.seriesVerified, s.eligible, s.roi, s.units], [1, 0, 0, null, null]);

// Publishable: 100 checked, 100 with odds (100% coverage), half won at 2.00.
const full = Array.from({ length: 100 }, (_, i) =>
  row(i, i < 50 ? {} : { outcome: "LOST", finalAwayScore: 0 }));
s = performanceSummary(full, now);
eq([s.eligible, s.seriesVerified, s.oddsCoverage, s.returnPublishable], [100, 100, 1, true]);
eq([s.avgEntryOdds, s.medianEntryOdds, s.units, s.roi], [2, 2, 0, 0]);
// n gate: 99 included at 100% coverage still does not publish.
s = performanceSummary(full.slice(0, 99), now);
eq([s.eligible, s.oddsCoverage, s.roi, s.units], [99, 1, null, null]);
// Coverage gate: 100 included but only 100/130 checked have odds (<80%).
const thin = [...full, ...Array.from({ length: 30 }, (_, i) => row(200 + i, { entryCapture: null }))];
s = performanceSummary(thin, now);
ok(s.oddsCoverage !== null && s.oddsCoverage < 0.8);
eq([s.eligible, s.roi, s.units], [100, null, null]);
// Exactly 80%: 100 included / 125 checked publishes.
const exact = [...full, ...Array.from({ length: 25 }, (_, i) => row(300 + i, { entryCapture: null }))];
s = performanceSummary(exact, now);
eq([s.oddsCoverage, s.returnPublishable], [0.8, true]);
// Average vs median on a skewed slice; void refunds (net 0 for that row).
const skewed = [1.5, 2, 4].map((odds, i) =>
  row(400 + i, { entryCapture: { odds, capturedAt: new Date("2027-01-10T10:01:00Z"), bookmakerCount: 2 } }));
s = performanceSummary(skewed, now);
eq([s.avgEntryOdds, s.medianEntryOdds, s.oddsCoverage], [2.5, 2, 1]);
// Per-slice: category breakdown carries its own coverage/gate.
const slices = performanceBreakdown(
  [...full, row(500, { category: "VIP", entryCapture: null })], "category", now);
const banker = slices.find((x) => x.label === "BANKER")!;
const vip = slices.find((x) => x.label === "VIP")!;
eq([banker.oddsCoverage, banker.returnPublishable], [1, true]);
eq([vip.eligible, vip.oddsCoverage, vip.roi], [0, 0, null]);
console.log(`Odds coverage: ${checks} capture, series, gate and slice assertions passed`);
