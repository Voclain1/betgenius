/**
 * Favoured-result pass (src/lib/favouredResultPass.ts): which fixtures it
 * takes, which markets it may write, when it publishes, and that it spends no
 * API-Football quota and never archives. Pure, no database, no model call.
 *
 *   npx tsx scripts/check-favoured-result-pass.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  favouredMarkets, favouredSides, favouredPublishVerdict, isFavouredMarket, planFavouredTargets, FAVOURED_RESULT_INTENT, FAVOURED_PASS_DAILY_SPEND,
} from "../src/lib/favouredResultPass";
import { setDynamicFavoured } from "../src/lib/marqueeClubs";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const now = new Date("2026-12-03T10:00:00Z");
const at = (h: number) => new Date(now.getTime() + h * 3_600_000);

// ── markets ─────────────────────────────────────────────────────────────────
{
  const m = favouredMarkets(["AWAY"]);
  const types = new Set(m.map((x) => x.marketType));
  eq([...types].sort(), ["DRAW_NO_BET", "MATCH_WINNER", "TEAM_TOTAL", "WIN_EITHER_HALF"], "only the four market families the owner named");
  ok(isFavouredMarket(m, { marketType: "MATCH_WINNER", selection: { value: "AWAY" } }), "Real Madrid (away) to win is allowed");
  ok(!isFavouredMarket(m, { marketType: "MATCH_WINNER", selection: { value: "HOME" } }), "...the other side is not");
  ok(!isFavouredMarket(m, { marketType: "DOUBLE_CHANCE", selection: { value: "AWAY_OR_DRAW" } }), "double chance is never allowed");
  ok(!isFavouredMarket(m, { marketType: "OVER_UNDER", selection: { line: 2.5, direction: "OVER" } }), "match goals are never allowed");
  ok(isFavouredMarket(m, { marketType: "TEAM_TOTAL", selection: { direction: "OVER", line: 1.5, side: "AWAY" } }), "team goals over 1.5 for the favoured side (any key order)");
  ok(isFavouredMarket(m, { marketType: "TEAM_TOTAL", selection: { side: "HOME", line: 0.5, direction: "UNDER" } }), "opponent under 0.5 (a clean sheet) is allowed");
}
// ── sides ───────────────────────────────────────────────────────────────────
eq(favouredSides(548, 541), ["AWAY"], "Real Sociedad v Real Madrid: Madrid");
eq(favouredSides(529, 530), ["HOME", "AWAY"], "Barcelona v Atlético, unpriced: either side, the model chooses");
eq(favouredSides(529, 530, "HOME"), ["HOME"], "...priced: the market favourite");
eq(favouredSides(100_001, 100_002), [], "no favoured club: no target");
setDynamicFavoured([257]);
eq(favouredSides(257, 100_003), ["HOME"], "Rangers, favoured from the league table");
setDynamicFavoured([]);

// ── targets ─────────────────────────────────────────────────────────────────
{
  const L = (key: string, fx: number, h: number) => ({ matchKey: key, fixtureApiId: fx, leagueApiId: 140, leagueName: "La Liga", homeTeam: "H", awayTeam: "A", kickoff: at(h), round: null });
  const ledger = [L("548-541-x", 1, 30), L("40-100009-x", 2, 10), L("100001-100002-x", 3, 20), L("50-100010-x", 4, 1), L("529-530-x", 5, 200), L("42-100011-x", 6, 40)];
  const rows = [
    { fixtureApiId: 6, homeTeamApiId: 42, awayTeamApiId: 100_011, kickoff: at(40), status: "PUBLISHED", provenance: null, marketType: "MATCH_WINNER", selection: { value: "HOME" }, fromPass: false },
    { fixtureApiId: 2, homeTeamApiId: 40, awayTeamApiId: 100_009, kickoff: at(10), status: "PUBLISHED", provenance: null, marketType: "OVER_UNDER", selection: { line: 2.5, direction: "OVER" }, fromPass: false, categories: ["SAME_GAME_DOUBLE"] },
  ];
  const plan = planFavouredTargets({ ledger, rows, attempts: [], now, limit: 5 });
  eq(plan.targets.map((t) => t.fixtureApiId), [2, 1], "favoured fixtures in the window, soonest first; an Over 2.5 combo leg on the fixture does not count");
  const cover = (status: string) => ({ ...rows[1], status, marketType: "BTTS", selection: { value: "YES" }, categories: ["FEATURED"] });
  eq(planFavouredTargets({ ledger, rows: [...rows, cover("PUBLISHED")], attempts: [], now, limit: 5 }).targets.map((t) => t.fixtureApiId), [1], "a free pick already on the match: no model call (model spend, Dec 2026)");
  eq(planFavouredTargets({ ledger, rows: [...rows, cover("PENDING_REVIEW")], attempts: [], now, limit: 5 }).skipped.MATCH_COVERED, 1, "...nor while one waits for review");
  eq(plan.skipped, { NOT_FAVOURED: 1, OUTSIDE_WINDOW: 2, HAS_RESULT_PICK: 1 }, "skips: not favoured, under 2h or past five days, already has Arsenal to win");
  eq(planFavouredTargets({ ledger, rows, attempts: [], backingOff: new Set([2]), now, limit: 1 }).targets.map((t) => t.fixtureApiId), [1], "a fixture backing off after a failed call is retried later, not dropped");
  const spent = Array.from({ length: FAVOURED_PASS_DAILY_SPEND }, () => ({ fixtureApiId: 9, createdAt: now }));
  ok(planFavouredTargets({ ledger, rows, attempts: spent, now, limit: 1 }).stoodDown, "stands down at the daily model-spend cap");
}
// ── publication ─────────────────────────────────────────────────────────────
{
  const allowed = favouredMarkets(["AWAY"]);
  const row = { intent: FAVOURED_RESULT_INTENT, status: "PENDING_REVIEW", rewriteCount: 0, marketType: "MATCH_WINNER", selection: { value: "AWAY" }, provenance: null, confidence: 68, contextComplete: true, kickoff: at(20) };
  const fx = { allowed, priceFailure: null, verifiedPrice: true, sideWinPrice: 1.45, clashes: 0 };
  eq(favouredPublishVerdict(row, fx, now), { publish: true, blocks: [] }, "Real Madrid to win at 1.45, 68, full evidence: published");
  eq(favouredPublishVerdict(row, { ...fx, verifiedPrice: false }, now).blocks, ["NO_VERIFIED_PRICE"], "no price: held for review");
  eq(favouredPublishVerdict({ ...row, confidence: 55 }, fx, now).blocks, ["BELOW_CONFIDENCE"], "below 60: held");
  eq(favouredPublishVerdict(row, { ...fx, clashes: 1 }, now).blocks, ["SAME_OR_CONFLICTING_PICK_ON_FIXTURE"], "same or contradicting pick already published: held");
  const weh = { ...row, marketType: "WIN_EITHER_HALF" };
  ok(favouredPublishVerdict(weh, { ...fx, verifiedPrice: false, sideWinPrice: 1.6 }, now).publish, "win either half: published when the side's 1X2 price shows it backed (1.60)");
  ok(!favouredPublishVerdict(weh, { ...fx, verifiedPrice: false, sideWinPrice: 1.12 }, now).publish, "...held when the side is so short it is near a formality");
  eq(favouredPublishVerdict({ ...row, marketType: "TEAM_TOTAL", selection: { side: "AWAY", line: 1.5, direction: "OVER" } }, { ...fx, priceFailure: { reason: "TEAM_TOTAL_UNPRICED", marketType: "TEAM_TOTAL", selection: null, median: null }, verifiedPrice: false }, now).blocks,
    ["PRICE_CHECK_FAILED"], "team goals have no cached price: held for review");
  ok(!favouredPublishVerdict({ ...row, marketType: "DOUBLE_CHANCE", selection: { value: "AWAY_OR_DRAW" } }, fx, now).publish, "anything outside the list is never published");
}
// ── wiring: budget, no rejection, no archive ────────────────────────────────
{
  const pass = readFileSync("src/lib/favouredResultPass.ts", "utf8") + readFileSync("src/lib/generation/favouredRun.ts", "utf8");
  ok(!/"ARCHIVE"/.test(pass) && !/ARCHIVED"\s*}/.test(pass.replace(/status: \{ not: "ARCHIVED" \}/g, "")), "the pass never archives");
  ok(/withNoFootballApiCalls\(\(\) => generateAndPersistPrediction/.test(pass), "no API-Football calls: the whole generation is wrapped");
  ok(/FAVOURED_LOCK_KEY = "favoured-pass-run"/.test(pass), "its own lease: never makes another lane stand down");
  ok(/backOffFavouredFixture/.test(pass), "a failed call backs off and retries, not rejected");
  const gen = readFileSync("src/lib/ai/generate.ts", "utf8");
  ok(/allowedMarkets: allowed, cacheOnlyEvidence: true,/.test(pass) && /cacheOnly: input\.intent === EARLY_FREE_GENERATION_INTENT \|\| input\.cacheOnlyEvidence === true/.test(gen), "evidence and odds read from cache only");
  ok(/riskCalibration: favoured \? false/.test(gen), "no lower-risk calibration steering it to a double chance");
  ok(/!earlyFree && !favoured && modelDrafts\.length > 0 && payable\.length === 0/.test(gen), "never rejected on price: held for review instead");
  ok(/favoured \? modelDrafts\.slice\(0, 1\)/.test(gen), "one pick per fixture");
  ok(/marketBreadth === "multi" && !favoured/.test(gen), "no combo built from its drafts");
  ok(/NOT: \{ aiJob: \{ is: \{ prompt: \{ contains: `"intent":"FAVOURED_RESULT"` \} \} \} \}/.test(readFileSync("src/lib/predictions.ts", "utf8")), "its pick never blocks the early lane's own pick on the fixture");
  ok(/favoured-run\?limit=1/.test(readFileSync("deploy/ops/crontab", "utf8")), "scheduled beside the early lane");
}
console.log(`PASS: favoured-result pass — ${n} assertions`);
