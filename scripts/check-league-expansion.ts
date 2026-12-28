import assert from "node:assert";
import { generationTierOf, LEAGUE_CATALOGUE } from "../src/lib/leagues";
import { selectiveLeagueRule, strongTeamIds } from "../src/lib/generation/selectiveLeagues";
import { PAID_WIDEST_LEAGUE_IDS } from "../src/lib/vipPremiumOverlay";
import { getLeagueVisual } from "../src/lib/leagueVisual";

const added: Array<[number, string]> = [
  [308, "FALLBACK"], [276, "DEEP_FALLBACK"], [111, "DEEP_FALLBACK"],
  [183, "DEEP_FALLBACK"], [184, "DEEP_FALLBACK"],
  [305, "FALLBACK"], [959, "DEEP_FALLBACK"],
];
for (const [id, tier] of added) {
  assert(LEAGUE_CATALOGUE.some((l) => l.id === id), `${id} catalogued`);
  assert.strictEqual(generationTierOf(id), tier, `${id} tier ${tier} (never CORE/SECONDARY daily scan)`);
  const rule = selectiveLeagueRule(id);
  assert(rule && rule.topN === 4 && rule.minPlayed === 5, `${id} selective top-4 only`);
  assert(PAID_WIDEST_LEAGUE_IDS.includes(id), `${id} reachable by paid metals behind identical gate`);
  // No table = no strong teams = fail closed, never a free pass.
  assert.strictEqual(strongTeamIds(id, null).size, 0, `${id} fails closed without standings`);
}
assert.strictEqual(selectiveLeagueRule(959)?.standingsLeagueId, 305, "Stars Cup judged by Stars League table");
for (const l of LEAGUE_CATALOGUE) assert(getLeagueVisual(l.id)?.name === l.name, `${l.id} visual table in sync`);
console.log("check-league-expansion PASS");
