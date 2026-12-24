/**
 * Front-page order (owner's direction, 3 Dec 2026): the administrator's order
 * first, then marquee clubs on every free list, then confidence. Paid feeds
 * keep confidence first. Pure, no database.
 *
 *   npx tsx scripts/check-front-page-order.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compareFreeEditorialRank, comparePredictionsForDisplay, orderForDisplay } from "../src/lib/predictionOrdering";
import { isMarqueePick, MARQUEE_CLUBS, favouredFromStandings, setDynamicFavoured, marqueeRank, FAVOURED_LEAGUES, FAVOURED_MIN_CONFIDENCE } from "../src/lib/marqueeClubs";
import { selectHomepageFeatured, selectHomepageGenius } from "../src/lib/homepageFeatured";
import { selectCuratedIds, compareBankerRank } from "../src/lib/geniusCuration";
import { demote, move, pinBottom, pinTop, planFromRows, reset, storedFields, validatePlan } from "../src/lib/displayOrderPlan";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id);

// 2 Dec 2026, as it was: a lower-league 78 led and Manchester City sat 24th.
const city = { id: "city", confidence: 64, leagueApiId: 39, homeTeamApiId: 50, awayTeamApiId: 100_001, outcome: "PENDING", marketType: "MATCH_WINNER", publishedAt: "2026-12-02T08:00:00Z" };
const real = { id: "real", confidence: 61, leagueApiId: 140, homeTeamApiId: 100_002, awayTeamApiId: 541, outcome: "PENDING", marketType: "MATCH_WINNER", publishedAt: "2026-12-02T08:00:00Z" };
const minor = { id: "minor", confidence: 78, leagueApiId: 999, homeTeamApiId: 100_003, awayTeamApiId: 100_004, outcome: "PENDING", marketType: "DOUBLE_CHANCE", publishedAt: "2026-12-02T08:00:00Z" };
const minor2 = { id: "minor2", confidence: 74, leagueApiId: 998, homeTeamApiId: 100_005, awayTeamApiId: 100_006, outcome: "PENDING", marketType: "BTTS", publishedAt: "2026-12-02T08:00:00Z" };
const day = [minor, minor2, real, city];

// ── marquee clubs ────────────────────────────────────────────────────────────
ok(["Real Madrid", "Barcelona", "Liverpool", "Manchester City", "Arsenal", "Chelsea", "Bayern Munich", "Borussia Dortmund", "Newcastle"].every((c) => Object.values(MARQUEE_CLUBS).includes(c)), "the clubs the owner named are marquee");
ok(isMarqueePick(city) && isMarqueePick(real) && !isMarqueePick(minor), "a match is marquee when either side is");

// ── free lists: marquee first, whatever the confidence ──────────────────────
eq(ids(orderForDisplay(day)), ["city", "real", "minor", "minor2"], "free list: marquee picks lead, then confidence within each group");
eq(ids(orderForDisplay(day, { marquee: false })), ["minor", "minor2", "city", "real"], "paid list ({ marquee: false }): confidence first, unchanged");
const settledCity = { ...city, id: "settled-city", outcome: "WON", kickoff: "2026-12-01T20:00:00Z" };
eq(orderForDisplay([settledCity, minor]).map((r) => r.id), ["minor", "settled-city"], "settled picks still follow pending ones");

// ── the administrator's order beats everything ───────────────────────────────
const pinnedMinor2 = { ...minor2, displayPin: 1 };
const demotedCity = { ...city, displayDemoted: true };
eq(ids(orderForDisplay([minor, pinnedMinor2, real, demotedCity])), ["minor2", "real", "minor", "city"], "a pin beats marquee; a removed marquee pick goes last");
eq(ids(orderForDisplay([{ ...minor, displayPin: 2 }, { ...minor2, displayPin: 1 }, real])), ["minor2", "minor", "real"], "pins in the administrator's order");
eq(ids(orderForDisplay([pinnedMinor2, minor, { ...real, displayDemoted: true }], { marquee: false })), ["minor2", "minor", "real"], "pins and removals apply to paid lists too");
ok(comparePredictionsForDisplay(pinnedMinor2, city) < 0, "comparator: pinned before marquee");

// ── homepage excerpts ───────────────────────────────────────────────────────
const legs = new Map();
eq(ids(selectHomepageFeatured(day, legs, 3)), ["city", "real", "minor"], "homepage Featured: marquee first");
eq(ids(selectHomepageGenius(day, legs, 2)), ["city", "real"], "homepage Genius: marquee first");
eq(ids(selectHomepageFeatured([minor, city, { ...minor2, displayPin: 1 }], legs, 2)), ["minor2", "city"], "homepage: a pin leads the excerpt");
eq(ids(selectHomepageFeatured([minor, { ...city, displayDemoted: true }], legs, 1)), ["minor"], "homepage: a removed pick loses its slot");

// ── free selection: curation, Banker, Bet of the Day ────────────────────────
const cur = day.map((r) => ({ ...r, confidence: r.confidence + 10 }));
eq(selectCuratedIds(cur, 70, 1, 2, { hardFloor: true, confidenceFirst: true, marquee: true }), ["city", "real"], "free curation: marquee picks above the floor are chosen first");
eq(selectCuratedIds(cur, 70, 1, 2, { hardFloor: true, confidenceFirst: true }), ["minor", "minor2"], "paid curation (no marquee): unchanged");
eq(selectCuratedIds(day, 70, 1, 2, { hardFloor: true, confidenceFirst: true, marquee: true }), ["minor", "minor2"], "the floor still holds: a marquee pick below it is not chosen");
ok(compareBankerRank(city, minor) < 0, "Banker: marquee first");
ok(compareFreeEditorialRank(real, minor) < 0 && compareFreeEditorialRank({ ...minor, displayPin: 1 }, real) < 0, "Bet of the Day: pin, then marquee");

// ── the plan the admin page edits ───────────────────────────────────────────
{
  let p = { pinned: [] as string[], demoted: [] as string[] };
  p = pinTop(p, "a"); p = pinTop(p, "b"); p = pinBottom(p, "c");
  eq(p.pinned, ["b", "a", "c"], "pin to top / below pins");
  p = move(p, "c", -1); eq(p.pinned, ["b", "c", "a"], "move up");
  eq(move(p, "b", -1), p, "move up at the top is a no-op");
  p = demote(p, "a"); eq(p, { pinned: ["b", "c"], demoted: ["a"] }, "remove from top unpins");
  p = pinTop(p, "a"); eq(p, { pinned: ["a", "b", "c"], demoted: [] }, "pinning a removed pick restores it");
  p = reset(p, "b"); eq(p.pinned, ["a", "c"], "unpin");
  eq(storedFields({ pinned: ["c", "a"], demoted: ["d"] }, ["a", "b", "c", "d"]), [
    { id: "a", displayPin: 2, displayDemoted: false }, { id: "b", displayPin: null, displayDemoted: false },
    { id: "c", displayPin: 1, displayDemoted: false }, { id: "d", displayPin: null, displayDemoted: true },
  ], "stored: pins from 1, removals flagged, the rest cleared");
  eq(planFromRows([{ id: "x", displayPin: 2, displayDemoted: false }, { id: "y", displayPin: 1, displayDemoted: false }, { id: "z", displayPin: null, displayDemoted: true }]), { pinned: ["y", "x"], demoted: ["z"] }, "plan read back from rows");
  assert.throws(() => validatePlan({ pinned: ["other-day"], demoted: [] }, new Set(["a"]))); n++;
  assert.throws(() => validatePlan({ pinned: ["a"], demoted: ["a"] }, new Set(["a"]))); n++;
}

// ── leaders and in-form teams, from the cached standings ───────────────────
{
  const table = [
    { rank: 1, teamId: 1, form: "WWDWL" }, { rank: 2, teamId: 2, form: "LLDWL" }, { rank: 3, teamId: 3, form: "DDDDD" },
    { rank: 4, teamId: 4, form: "WWWWL" }, { rank: 5, teamId: 5, form: "WWWLL" }, { rank: 6, teamId: 6, form: "WWWWW" },
    { rank: 7, teamId: 7, form: "WWWWW" }, { rank: 8, teamId: 8, form: "LLLLL" },
  ];
  eq(favouredFromStandings(144, table), [1, 2, 3, 4], "Belgium: top three, plus 4th in form (4 wins in 5) and in the top half");
  eq(favouredFromStandings(179, table), [1, 2, 4], "Scotland: top two, plus in-form top-half teams; 7th (bottom half) is not favoured however good its form");
  eq(favouredFromStandings(39, table).slice(0, 6), [1, 2, 3, 4, 5, 6], "Premier League: top six");
  eq(favouredFromStandings(9999, table), [], "a league not on the list gives nothing");
  ok([94, 88, 144, 203, 179, 135, 61].every((id) => id in FAVOURED_LEAGUES), "Portugal, Netherlands, Belgium, Turkey, Scotland, Italy and France are covered");
  const genk = { id: "genk", confidence: 66, leagueApiId: 144, homeTeamApiId: 100_742, awayTeamApiId: 100_900, outcome: "PENDING" };
  ok(!isMarqueePick(genk), "not favoured before the standings load");
  setDynamicFavoured([100_742]);
  ok(isMarqueePick(genk) && marqueeRank(genk) === 0, "favoured once the standings name it");
  eq(ids(orderForDisplay([minor, genk])), ["genk", "minor"], "a favoured league leader leads a free list");
  setDynamicFavoured([]);
}
// ── unless the pick is not good enough ───────────────────────────────────────
{
  const weakCity = { ...city, id: "weak-city", confidence: FAVOURED_MIN_CONFIDENCE - 1 };
  eq(marqueeRank(weakCity), 1, "a favoured match whose pick is below the bar gets no favour");
  eq(ids(orderForDisplay([weakCity, minor])), ["minor", "weak-city"], "...and is ranked like any other pick");
  eq(marqueeRank({ ...city, confidence: null }), 0, "a locked pick (number blanked) keeps its favour");
}
// ── confidence is hidden from readers ───────────────────────────────────────
{
  const { SHOW_PUBLIC_CONFIDENCE } = require("../src/lib/publicConfidence");
  ok(SHOW_PUBLIC_CONFIDENCE === false, "public confidence switched off");
  for (const f of ["src/components/PredictionCard.tsx", "src/components/PredictionsTable.tsx", "src/components/HeroSlider.tsx", "src/components/MatchVerdict.tsx", "src/components/BetOfTheDayCard.tsx", "src/components/personal/DashboardParts.tsx", "src/lib/matchFacts.ts", "src/lib/seo.tsx", "src/app/api/predictions/route.ts"])
    ok(readFileSync(f, "utf8").includes("SHOW_PUBLIC_CONFIDENCE"), "confidence display gated: " + f);
  const { verdictLine } = require("../src/lib/matchFacts");
  ok(!/%/.test(verdictLine({ market: "Match Winner", pick: "Real Madrid", confidence: 77 })), "the verdict sentence carries no number");
}

// ── wiring ──────────────────────────────────────────────────────────────────
{
  const feeds = readFileSync("src/lib/categoryPredictions.ts", "utf8");
  ok(/orderForDisplay\(rows, \{ marquee: !PAID_FEEDS\.has\(cat\) \}\)/.test(feeds), "category feeds: marquee on free, off for VIP/PREMIUM");
  ok(/take: FEED_QUERY_CAP/.test(feeds) && /paidUnlimited \? FEED_QUERY_CAP : FEED_LIMIT/.test(feeds), "category feeds are cut after ranking, not by kickoff; paid unlimited when metals on");
  const api = readFileSync("src/app/api/predictions/route.ts", "utf8");
  ok(/marquee: category !== "VIP" && category !== "PREMIUM"/.test(api) && /paidUnlimited \? 400 : 60/.test(api), "predictions API: same rules, paid unlimited when metals on");
  ok(/marquee: !rule\.paid/.test(readFileSync("src/lib/geniusCuration.ts", "utf8")), "curation: marquee for free tiers only");
  ok(/compareFreeEditorialRank/.test(readFileSync("src/lib/betOfTheDay.ts", "utf8")), "Bet of the Day uses the free ranking");
  ok(/compareAdminAndMarquee/.test(readFileSync("src/lib/heroSlides.ts", "utf8")), "hero slides: administrator, then marquee");
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  ok(/displayPin\s+Int\?/.test(schema) && /displayDemoted\s+Boolean\s+@default\(false\)/.test(schema), "schema: displayPin and displayDemoted");
  const route = readFileSync("src/app/api/admin/display-order/route.ts", "utf8");
  for (const f of ["src/lib/categoryPredictions.ts", "src/app/(public)/page.tsx", "src/lib/betOfTheDay.ts", "src/lib/heroSlides.ts", "src/lib/geniusCuration.ts", "src/lib/marketPredictions.ts", "src/app/api/predictions/route.ts"])
    ok(readFileSync(f, "utf8").includes("await loadFavouredTeams()"), "standings-based favourites loaded before ranking: " + f);
  ok((route.match(/isAdmin\(session\?\.user\.role\)/g) ?? []).length === 2, "display-order API: admin only, both methods");
}
console.log(`PASS: front-page order — ${n} assertions`);
