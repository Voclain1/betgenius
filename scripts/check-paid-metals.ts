/**
 * Paid metals (24 Dec 2026): bands, Platinum exclusivity, survivor retention,
 * unlimited supply wiring, day-ahead alerts, metal track record.
 */
import { readFileSync } from "node:fs";
import {
  assessMetal, categoriesForMetal, groupByMetal, metalConfig, metalOf,
  paidMetalsEnabled, selectFixtureSurvivors, VIP_METALS,
} from "../src/lib/paidMetals";
import { paidScopeFor, PAID_WIDEST_LEAGUE_IDS, paidAutoPublishVerdict, paidPublishFixture } from "../src/lib/vipPremiumOverlay";
import { paidDailyAttempts, paidDailySpendCap } from "../src/lib/vipQuotaExperiment";
import { supplyAlertsDue, type PaidDayForecast } from "../src/lib/paidSupplyForecast";
import { dailyPicksEmail } from "../src/lib/mail/templates";

let pass = 0, fail = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else { fail++; console.log(`FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
};
const ok = (name: string, cond: boolean) => eq(name, cond, true);

const gate = { gateConfirmed: true, bookmakers: 9 };
// Bands
eq("84/82 gap2 9books = Platinum", assessMetal({ ...gate, calibratedConfidence: 84, marketProbability: 82, gapPP: 2 })?.metal, "PLATINUM");
eq("80/82 edge-2 = Platinum boundary (80 threshold)", assessMetal({ ...gate, calibratedConfidence: 80, marketProbability: 82, gapPP: 2 })?.metal, "PLATINUM");
eq("82/86 edge-4 = Gold not Platinum", assessMetal({ ...gate, calibratedConfidence: 82, marketProbability: 86, gapPP: 4 })?.metal, "GOLD");
eq("84/82 thin books = Gold", assessMetal({ gateConfirmed: true, bookmakers: 5, calibratedConfidence: 84, marketProbability: 82, gapPP: 2 })?.metal, "GOLD");
eq("79/78 = Gold", assessMetal({ ...gate, calibratedConfidence: 79, marketProbability: 78, gapPP: 1 })?.metal, "GOLD");
eq("76/76 = Silver", assessMetal({ ...gate, calibratedConfidence: 76, marketProbability: 76, gapPP: 0 })?.metal, "SILVER");
eq("75/85 gap10 = Silver", assessMetal({ ...gate, calibratedConfidence: 75, marketProbability: 85, gapPP: 10 })?.metal, "SILVER");
eq("market 90 too short = no metal", assessMetal({ ...gate, calibratedConfidence: 90, marketProbability: 90, gapPP: 0 }), null);
eq("unpriced = no metal", assessMetal({ gateConfirmed: true, bookmakers: 9, calibratedConfidence: 84, marketProbability: null, gapPP: null }), null);
// Bronze: human only
eq("near-miss without admin = nothing", assessMetal({ gateConfirmed: false, bookmakers: 6, calibratedConfidence: 72, marketProbability: 73, gapPP: 1 }), null);
eq("near-miss admin-approved = Bronze", assessMetal({ gateConfirmed: false, adminApproved: true, bookmakers: 6, calibratedConfidence: 72, marketProbability: 73, gapPP: 1 })?.metal, "BRONZE");
eq("below bronze benchmark = nothing", assessMetal({ gateConfirmed: false, adminApproved: true, bookmakers: 6, calibratedConfidence: 65, marketProbability: 73, gapPP: 8 }), null);
// Edge / fair odds
const plat = assessMetal({ ...gate, calibratedConfidence: 84, marketProbability: 80, gapPP: 4 })!;
eq("edge pp", plat.edgePP, 4);
eq("fair odds", plat.fairOdds, 1.25);
// Exclusivity
eq("Platinum Premium-only tags", categoriesForMetal("PLATINUM"), ["PREMIUM"]);
eq("Gold both tags", categoriesForMetal("GOLD"), ["VIP", "PREMIUM"]);
ok("VIP metals exclude Platinum", !(VIP_METALS as readonly string[]).includes("PLATINUM"));
eq("metals default on", paidMetalsEnabled({}), true);
eq("metals rollback", paidMetalsEnabled({ PAID_METALS: "off" }), false);
// Survivor selection: families + retain, never discard
const surv = selectFixtureSurvivors([
  { id: "a", marketType: "MATCH_WINNER", score: 90 },
  { id: "b", marketType: "DOUBLE_CHANCE", score: 85 },
  { id: "c", marketType: "OVER_UNDER", score: 80 },
  { id: "d", marketType: "BTTS", score: 70 },
], metalConfig({}));
eq("promote result+goals families", surv.promote.map((x) => x.id), ["a", "c"]);
eq("retain twin + third family, discard none", surv.retain.map((x) => x.id), ["b", "d"]);
eq("unlimited per fixture env", selectFixtureSurvivors([
  { id: "a", marketType: "MATCH_WINNER", score: 90 },
  { id: "c", marketType: "OVER_UNDER", score: 80 },
  { id: "d", marketType: "BTTS", score: 70 },
], metalConfig({ PAID_METAL_MAX_PER_FIXTURE: "0" })).promote.length, 3);
// Scope: all leagues under metals
const now = new Date("2026-12-24T08:00:00Z");
const scope = paidScopeFor([], now, {});
eq("metals scope = widest (all tiers)", scope.leagueIds.size, new Set(PAID_WIDEST_LEAGUE_IDS).size);
const healthy = Array.from({ length: 20 }, () => ({ leagueApiId: 39, kickoff: new Date(now.getTime() + 12 * 3_600_000), status: "SUCCEEDED" }));
ok("metals scope smaller when off (healthy slate)", paidScopeFor(healthy, now, { PAID_METALS: "off" }).leagueIds.size < scope.leagueIds.size);
// Quota defaults
eq("attempts default metals", paidDailyAttempts({}), 32);
eq("attempts rollback", paidDailyAttempts({ PAID_METALS: "off" }), 16);
eq("spend default metals", paidDailySpendCap({}), 48);
// Publish verdict: Platinum tag + Gold premium tag + family conflict
const verdict = { confirmed: true, marketProbability: 82, calibratedConfidence: 84, gapPP: 2, bookmakers: 9 };
const row = { provenance: "PREMIUM_GENERATED", intent: "VIP_PREMIUM", status: "PENDING_REVIEW", rewriteCount: 0, marketType: "MATCH_WINNER", confidence: 84, contextComplete: true, leagueApiId: 39, categories: ["PREMIUM"] };
const fixture = { ordinaryCovered: true, conflictingDedicated: false, repeatsExisting: false, withinDailyQuota: true };
eq("Platinum Premium-only publishes", paidAutoPublishVerdict(row, verdict, fixture).publish, true);
const goldRow = { ...row, provenance: "VIP_GENERATED", confidence: 79, categories: ["VIP", "PREMIUM"] };
eq("Gold both-tags publishes", paidAutoPublishVerdict(goldRow, { confirmed: true, marketProbability: 78, calibratedConfidence: 79, gapPP: 1, bookmakers: 6 }, fixture).publish, true);
const conflict = paidPublishFixture(
  { id: "x", marketType: "OVER_UNDER", selection: { value: "Over 2.5" } }, "SUCCEEDED",
  [{ id: "y", provenance: "VIP_GENERATED", marketType: "MATCH_WINNER", selection: { value: "HOME" }, status: "PUBLISHED" },
   { id: "z", provenance: "STANDARD_CURATED", marketType: "MATCH_WINNER", selection: { value: "AWAY" }, status: "PUBLISHED" }],
  true,
);
eq("goals pick beside result pick: no conflict", conflict.conflictingDedicated, false);
// Day-ahead alerts
const fc: PaidDayForecast[] = [
  { day: "2026-12-24", offset: 0, publishedVip: 2, publishedPremium: 0, byMetal: { PLATINUM: 0, GOLD: 1, SILVER: 1, BRONZE: 0 }, awaitingReview: 3, coveredFixtures: 40 },
  { day: "2026-12-25", offset: 1, publishedVip: 1, publishedPremium: 1, byMetal: { PLATINUM: 0, GOLD: 0, SILVER: 1, BRONZE: 0 }, awaitingReview: 2, coveredFixtures: 50 },
  { day: "2026-12-26", offset: 2, publishedVip: 9, publishedPremium: 5, byMetal: { PLATINUM: 1, GOLD: 3, SILVER: 5, BRONZE: 0 }, awaitingReview: 0, coveredFixtures: 200 },
];
const alerts = supplyAlertsDue(fc, {});
ok("tomorrow low supply alerts a day ahead", alerts.some((a) => a.cause === "SUPPLY_LOW_AHEAD" && a.day === "2026-12-25"));
ok("candidates waiting alerts", alerts.some((a) => a.cause === "CANDIDATES_WAITING"));
ok("healthy day-after silent", !alerts.some((a) => a.day === "2026-12-26" && a.cause === "SUPPLY_LOW_AHEAD"));
eq("alerts off with metals off", supplyAlertsDue(fc, { PAID_METALS: "off" }).length, 0);
// Metal track record (source pins; computePaidPerformance itself is covered
// by check-paid-subscriber in CI with fresh modules)
const perfSrc = readFileSync("src/lib/paidPerformance.ts", "utf8");
ok("byMetal computed", perfSrc.includes("byMetal: PAID_METALS.map"));
ok("byMetal entry ROI", perfSrc.includes("entryReturnPct: entry.returnPct"));
// metalOf legacy derivation + grouping
eq("metalOf frozen", metalOf({ marketConfirmation: { metal: "GOLD" } }), "GOLD");
eq("metalOf derived silver", metalOf({ marketConfirmation: { marketProbability: 76, calibratedConfidence: 76, gapPP: 0, bookmakers: 6 } }), "SILVER");
eq("group order", groupByMetal([{ m: "SILVER" as const }, { m: "PLATINUM" as const }], (r) => r.m).map((g) => g.metal), ["PLATINUM", "SILVER"]);
// Email metal sections, Platinum never in VIP subject breakdown by construction
const email = dailyPicksEmail({
  tier: "PREMIUM", dateLabel: "Thu 24 Dec", unsubscribeUrl: null, feedHref: "https://www.betgenius.ng/predictions/premium",
  picks: [
    { tier: "PREMIUM", metal: "PLATINUM", home: "A", away: "B", league: "L", kickoff: new Date(), market: "Match Winner", pick: "A to win", odds: 1.22, href: "https://x" },
    { tier: "VIP", metal: "BRONZE", home: "C", away: "D", league: "L", kickoff: new Date(), market: "Goals", pick: "Over 1.5", odds: 1.3, href: "https://y" },
  ],
});
ok("email Platinum section", email.html.includes("Platinum picks (1)"));
ok("email Bronze section", email.text.includes("Bronze picks (1)"));
// Wiring pins
const pipeline = readFileSync("src/lib/vipPremiumPipeline.ts", "utf8");
ok("gate retains survivors", pipeline.includes("retainForReview") && pipeline.includes("retainedSurvivors"));
ok("gate stamps metal", pipeline.includes("metal: m?.metal"));
const queue = readFileSync("src/lib/paidNearMissQueue.ts", "utf8");
ok("queue stamps Bronze", queue.includes('metal: "BRONZE"'));
const curation = readFileSync("src/lib/geniusCuration.ts", "utf8");
ok("curation paid cap lifted", curation.includes("POSITIVE_INFINITY"));
const feed = readFileSync("src/lib/categoryPredictions.ts", "utf8");
ok("paid feed unlimited", feed.includes("paidUnlimited"));

console.log(`paid-metals: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
