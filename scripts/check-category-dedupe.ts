/**
 * One pick per match per category (21 Dec 2026): duplicate collapse,
 * strongest wins, cross-category allowed, combos exempt.
 */
import { readFileSync } from "node:fs";
import { strongestPerFixture, comparePickStrength } from "../src/lib/categoryDedupe";
import { selectCuratedIds } from "../src/lib/geniusCuration";

let pass = 0, fail = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) === JSON.stringify(want)) pass++;
  else { fail++; console.log(`FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
};
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const gala = (id: string, confidence: number, extra: object = {}) => ({
  id, confidence, marketType: "MATCH_WINNER", fixtureApiId: 123,
  homeTeamApiId: 1, awayTeamApiId: 2, homeTeam: "Galatasaray", awayTeam: "Mus Sport",
  kickoff: new Date("2026-12-23T18:30:00Z"), ...extra,
});

// Evidence case: win + double chance same match, same feed -> strongest only
eq("galatasaray collapse", ids(strongestPerFixture([
  gala("win", 82), gala("dc", 88, { marketType: "DOUBLE_CHANCE" }),
])), ["dc"]);
eq("trabzonspor collapse", ids(strongestPerFixture([
  { id: "a", confidence: 79, homeTeam: "Trabzonspor", awayTeam: "Kocaelispor", kickoff: "2026-12-21T17:00:00Z" },
  { id: "b", confidence: 84, homeTeam: "Trabzonspor", awayTeam: "Kocaelispor", kickoff: "2026-12-21T17:00:00Z" },
])), ["b"]);

// Calibrated confidence decides: Claude raw 76 (=83) beats Gemini raw 82
eq("calibrated wins", ids(strongestPerFixture([
  gala("gemini", 82, { model: "gemini:x" }), gala("claude", 76, { model: "anthropic:x" }),
])), ["claude"]);
// Market confirmation breaks a calibrated tie, then raw, then pin, then id
eq("market confirmed tie-break", comparePickStrength(
  gala("a", 80, { marketConfirmation: { confirmed: true, marketProbability: 81 } }),
  gala("b", 80, {})) < 0, true);
eq("pin tie-break", ids(strongestPerFixture([
  gala("plain", 80), gala("pinned", 80, { displayPin: 1 }),
])), ["pinned"]);

// Identity by any key: fixture id on one, names only on the other
eq("mixed identity", ids(strongestPerFixture([
  gala("fx", 90), { id: "names", confidence: 95, homeTeam: "Galatasaray", awayTeam: "Mus Sport", kickoff: "2026-12-23T18:30:00Z" },
])), ["names"]);
// Same pairing different days stays two matches
eq("different days kept", ids(strongestPerFixture([
  { id: "d1", confidence: 80, homeTeam: "A", awayTeam: "B", kickoff: "2026-12-23T18:00:00Z" },
  { id: "d2", confidence: 80, homeTeam: "A", awayTeam: "B", kickoff: "2026-12-26T18:00:00Z" },
])), ["d1", "d2"]);
// Combos exempt: combo + single same match both stay
eq("combo exempt", ids(strongestPerFixture([
  gala("single", 82), gala("combo", 90, { marketType: "SAME_GAME_DOUBLE" }),
])), ["single", "combo"]);
// Cross-category allowed: each feed collapses only its own rows
const geniusFeed = strongestPerFixture([gala("g1", 82), gala("g2", 80)]);
const goalsFeed = strongestPerFixture([gala("o1", 78, { marketType: "OVER_UNDER" })]);
eq("cross-category allowed", [ids(geniusFeed), ids(goalsFeed)], [["g1"], ["o1"]]);
// Winner order follows input order
eq("order preserved", ids(strongestPerFixture([
  { id: "x1", confidence: 70, homeTeam: "X", awayTeam: "Y", kickoff: "2026-12-23T18:00:00Z" },
  gala("weak", 75), gala("strong", 90),
])), ["x1", "strong"]);

// Curation selects one per fixture
eq("curation one per fixture", selectCuratedIds([
  { id: "c1", leagueApiId: 1, confidence: 82, fixtureApiId: 9, homeTeamApiId: 1, awayTeamApiId: 2, kickoff: new Date("2026-12-23T18:00:00Z") },
  { id: "c2", leagueApiId: 1, confidence: 88, fixtureApiId: 9, homeTeamApiId: 1, awayTeamApiId: 2, kickoff: new Date("2026-12-23T18:00:00Z") },
  { id: "c3", leagueApiId: 1, confidence: 85, fixtureApiId: 10, homeTeamApiId: 3, awayTeamApiId: 4, kickoff: new Date("2026-12-23T20:00:00Z") },
], 70, 5, 15, { hardFloor: true, confidenceFirst: true }).sort(), ["c2", "c3"]);

// Wiring pins: feeds, API, hubs, results all collapse
const read = (f: string) => readFileSync(f, "utf8");
eq("category feed collapses", /strongestPerFixture\(ordered\)/.test(read("src/lib/categoryPredictions.ts")), true);
eq("week feed collapses", /strongestPerFixture\(ranked\)/.test(read("src/lib/categoryPredictions.ts")), true);
eq("api collapses per category", /category \? strongestPerFixture\(ranked\)/.test(read("src/app/api/predictions/route.ts")), true);
eq("market hubs collapse", (read("src/lib/marketPredictions.ts").match(/strongestPerFixture\(onePerMatchAndPick/g) ?? []).length, 4);
eq("feed results collapse", /strongestPerFixture\(rows\)/.test(read("src/lib/feedResults.ts")), true);

console.log(`check-category-dedupe: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
