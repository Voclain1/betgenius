import assert from "node:assert";
import { suggestTopGames, parseCuratedRequest, type TopGameRow } from "../src/lib/paidTopGames";
import { deriveMarketAndPick, resolveMarket, isValidSelection } from "../src/lib/markets";
import { toBookmakerSelection } from "../src/lib/odds";
const now = new Date("2026-12-27T12:00:00Z");
const row = (p: Partial<TopGameRow>): TopGameRow => ({ id: "1", fixtureApiId: 1, leagueApiId: 40, leagueName: "Championship",
  homeTeam: "Coventry", awayTeam: "Chelsea", homeTeamApiId: 1, awayTeamApiId: 2, kickoff: new Date(now.getTime() + 72 * 3600e3),
  confidence: 68, categories: ["GENIUS"], status: "PUBLISHED", leagueRank: 10, priced: true, ...p });
assert.equal(suggestTopGames([row({})], now).length, 1, "gap suggested");
assert.equal(suggestTopGames([row({}), row({ id: "2", categories: ["VIP"] })], now).length, 0, "paid exists excluded");
assert.equal(suggestTopGames([row({ kickoff: new Date(now.getTime() + 24 * 3600e3) })], now).length, 0, "under 2 days excluded");
assert.equal(suggestTopGames([row({ kickoff: new Date(now.getTime() + 144 * 3600e3) })], now).length, 0, "over 5 days excluded");
const base = { sourcePredictionId: "1", marketType: "ASIAN_HANDICAP", selection: { value: "AWAY", line: 0.5 }, odds: 1.65, bookmakers: 5, confidence: 72, reasoning: "Chelsea are stronger; the goal start covers draw and win, risk is a narrow defeat.", metal: "SILVER", confirm: true, idempotencyKey: "abcdefghijklmnop" };
assert(parseCuratedRequest(base).ok, "Chelsea +0.5 silver ok");
assert(!parseCuratedRequest({ ...base, odds: 0 }).ok, "odds required");
assert(!parseCuratedRequest({ ...base, metal: "GOLD" }).ok, "no gold curated");
assert(!parseCuratedRequest({ ...base, confirm: false }).ok, "confirm required");
assert(!parseCuratedRequest({ ...base, odds: 1.2 }).ok, "silver odds floor");
assert(parseCuratedRequest({ ...base, odds: 1.2, metal: "BRONZE" }).ok, "bronze short ok labelled");
assert.equal(deriveMarketAndPick("ASIAN_HANDICAP", { value: "AWAY", line: 1 }, "Coventry", "Chelsea").pick, "Chelsea +1");
assert.equal(resolveMarket("ASIAN_HANDICAP", { value: "AWAY", line: 0.5 }, 1, 1), "WON");
assert.equal(resolveMarket("ASIAN_HANDICAP", { value: "AWAY", line: 1 }, 2, 1), "VOID", "whole line push refunds");
assert.equal(resolveMarket("ASIAN_HANDICAP", { value: "AWAY", line: 1 }, 3, 1), "LOST");
assert(!isValidSelection("ASIAN_HANDICAP", { value: "AWAY", line: 0.25 }), "quarter lines refused");
assert.deepEqual(toBookmakerSelection("ASIAN_HANDICAP", { value: "AWAY", line: 0.5 }), { market: "Asian Handicap", value: "Away +0.5" });
console.log("check-paid-top-games PASS");
