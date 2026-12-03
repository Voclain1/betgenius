/**
 * Markets an administrator names in a rewrite note (src/lib/directedMarkets.ts
 * parseNamedMarkets) and how the rewrite holds the new pick to them.
 * Pure, no database, no model call.
 *
 *   npx tsx scripts/check-named-markets.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseNamedMarkets, sameDirectedMarket, teamAliases } from "../src/lib/directedMarkets";

let n = 0;
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const MW = (value: string) => ({ marketType: "MATCH_WINNER", selection: { value } });
const DC = (value: string) => ({ marketType: "DOUBLE_CHANCE", selection: { value } });

// The owner's own example (3 Dec 2026): three markets, none a double chance or draw no bet.
eq(parseNamedMarkets("Manchester City to win or Manchester City to win either half or Manchester City to score two goals", "Manchester City", "Leeds"), [
  MW("HOME"), { marketType: "WIN_EITHER_HALF", selection: { value: "HOME" } }, { marketType: "TEAM_TOTAL", selection: { side: "HOME", line: 1.5, direction: "OVER" } },
], "the owner's example: win, win either half, two goals");
eq(parseNamedMarkets("Man City to win, not double chance or draw no bet", "Manchester City", "Leeds"), [MW("HOME")], "short name; what is ruled out is not offered");
eq(parseNamedMarkets("City to win", "Manchester City", "Leeds"), [MW("HOME")], "a distinctive word names the team");
eq(parseNamedMarkets("Real Madrid draw no bet", "Real Sociedad", "Real Madrid"), [{ marketType: "DRAW_NO_BET", selection: { value: "AWAY" } }], "draw no bet, away side, shared word 'Real' not confused");
eq(parseNamedMarkets("Newcastle or draw", "Newcastle", "Manchester United"), [DC("HOME_OR_DRAW")], "double chance only when it is named");
eq(parseNamedMarkets("Newcastle win or draw", "Newcastle", "Manchester United"), [DC("HOME_OR_DRAW")], "'win or draw' is a double chance");
eq(parseNamedMarkets("home win or the draw", "Tottenham", "Fulham"), [DC("HOME_OR_DRAW")], "'home win or the draw'");
eq(parseNamedMarkets("Over 2.5 goals or BTTS yes", "Barcelona", "Atletico Madrid"), [{ marketType: "OVER_UNDER", selection: { line: 2.5, direction: "OVER" } }, { marketType: "BTTS", selection: { value: "YES" } }], "goals markets");
eq(parseNamedMarkets("Make it Bayern to score 2 or more, or over 3.5 goals", "Bayern München", "SC Paderborn 07"), [{ marketType: "TEAM_TOTAL", selection: { side: "HOME", line: 1.5, direction: "OVER" } }, { marketType: "OVER_UNDER", selection: { line: 3.5, direction: "OVER" } }], "team goals and match goals");
eq(parseNamedMarkets("Instead of Newcastle or draw, go with Newcastle to win", "Newcastle", "Manchester United"), [MW("HOME")], "'instead of' excludes a market");
eq(parseNamedMarkets("Focus on the injuries and keep the pick", "Liverpool", "Sunderland"), [], "no market named: the note is advice only");
ok(teamAliases("Manchester United", "Chelsea", "HOME").includes("Man Utd"), "Man Utd alias");
ok(sameDirectedMarket({ marketType: "TEAM_TOTAL", selection: { direction: "OVER", line: 1.5, side: "HOME" } }, { marketType: "TEAM_TOTAL", selection: { side: "HOME", line: 1.5, direction: "OVER" } }), "selection key order does not matter");

// The rewrite enforces them in code.
const src = readFileSync("src/lib/ai/rewrite.ts", "utf8");
ok(/parseNamedMarkets\(reviewerNote, home, away\)/.test(src), "the rewrite reads named markets from the note");
ok(/riskCalibration: allowed\.length \? false/.test(src), "lower-risk calibration is off when markets are named");
ok(/drafts\.find\(isAllowed\)/.test(src) && /!drafts\.some\(isAllowed\)/.test(src), "only a named market can be chosen; otherwise retry, then refuse");
ok(/THE PICK MUST BE ONE OF THESE MARKETS/.test(src), "the model is told the options");
console.log(`PASS: named markets — ${n} assertions`);
