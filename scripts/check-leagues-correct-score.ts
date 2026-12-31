import { readFileSync } from "fs";
import { buildAnalysis, parseAnalysis, sanitizeCorrectScore, storedCorrectScore } from "../src/lib/predictionAnalysis";
import {
  companionMap,
  correctScoreAgreesWith,
  correctScoreOutcome,
  lookupCompanion,
  mapCorrectScoreRows,
  usableCorrectScore,
  type CompanionSourceRow,
} from "../src/lib/correctScoreCompanion";
import { parsePredictionOutput } from "../src/lib/ai/analysis";
import { scanDraftForCertainty } from "../src/lib/certaintyLanguage";
import { scanDraftForInternalTerminology } from "../src/lib/houseVoice";

const read = (p: string) => readFileSync(p, "utf8");
let fail = 0;
const check = (n: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"} ${n}`); if (!ok) fail++; };
const home = read("src/app/(public)/page.tsx");
const nav = read("src/components/Nav.tsx");
const predNav = read("src/lib/predictionNav.ts");
const cs = read("src/app/(public)/predictions/correct-score/page.tsx");
check("search below hero, not inside it", home.includes("Find your league, team or match") && home.includes("<SearchBox />") && home.indexOf("<SearchBox />") > home.indexOf("<HeroSlider") && !home.includes("<DiscoveryEntry />"));
check("hero slider untouched marker", home.includes("<HeroSlider slides={heroSlides} />"));
check("leagues nav desktop+drawer", nav.includes('label="Leagues"') && nav.includes("Top leagues &amp; competitions") && nav.includes("LEAGUE_GROUPS[0].items") && nav.includes("More leagues &amp; top teams"));
check("top competitions countries teams", predNav.includes("Top competitions") && predNav.includes("More countries") && predNav.includes("Top teams"));
check("correct score daily feed", cs.includes("getCorrectScorePredictions") && cs.includes("FeedDayTabs"));
check("correct score normal copy", !/hardest|high-variance|scam|stake small/i.test(cs) && cs.includes("exact final score we expect"));
check("correct score excluded from history", read("src/lib/trackRecord.ts").includes('HISTORY_EXCLUDED_MARKET') && read("src/lib/performanceData.ts").includes('marketType: { not: "CORRECT_SCORE" }'));
check("no sure/guaranteed claim", !/guaranteed correct score tips|sure odds/i.test(cs));
const cat=read("src/app/(public)/predictions/[category]/page.tsx");
check("correct score column today/featured only", cat.includes('cat === "TODAY" || cat === "FEATURED"') && cat.includes("showCorrectScore"));
check("homepage no correct score column", !home.includes("showCorrectScore") && !home.includes("correctScore"));
check("hybrid display: main tip + predicted score + extra pick, no cryptic separate label",
  read("src/components/PredictionCard.tsx").includes("Main tip ·")
  && read("src/components/PredictionCard.tsx").includes("Predicted score")
  && read("src/components/PredictionCard.tsx").includes("Extra pick · Correct score")
  && !read("src/components/PredictionCard.tsx").includes("Correct score · separate")
  && read("src/components/PredictionsTable.tsx").includes("Predicted score")
  && read("src/components/PredictionsTable.tsx").includes("Extra pick · Correct score")
  && !read("src/components/PredictionsTable.tsx").includes("(separate)")
  && read("src/components/CategoryPredictionsList.tsx").includes("Predicted score is a separate correct-score pick. It does not change whether the main tip wins.")
  && read("src/lib/correctScoreCompanion.ts").includes("never"));
check("category pills top6 + more, period visible", home.includes("HOME_CATEGORY_LINKS.slice(0, 6)") && home.includes("More tips") && home.includes("HOME_PERIOD_LINKS.map"));

// --- Companion field: same call, stored in analysisJson, no extra row ------
const companion = { home: 2, away: 1, confidence: 14, reasoning: "The home side creates more and both attacks are in scoring form." };
const primary = {
  marketType: "DOUBLE_CHANCE",
  selection: { value: "HOME_OR_DRAW" },
  overUnderLine: 2.5,
  overUnderDirection: "OVER" as const,
  confidence: 72,
  reasoning: "Home side unbeaten at home.",
};
const stored = buildAnalysis({ keyFactors: ["Home form"], correctScore: companion });
check("companion stored in analysisJson", stored.correctScore?.home === 2 && stored.correctScore?.away === 1 && stored.correctScore?.confidence === 14);
check("companion round-trips through parseAnalysis", parseAnalysis(JSON.parse(JSON.stringify(stored)))?.correctScore?.reasoning === companion.reasoning);
check("companion readable without key factors", storedCorrectScore({ v: 1, keyFactors: [], correctScore: companion })?.home === 2);
check("no companion stored when absent", buildAnalysis({ keyFactors: ["x"] }).correctScore === undefined);
check("prompt asks for the companion in the same call", read("src/lib/ai/analysis.ts").includes('"correctScore"') && read("src/lib/ai/analysis.ts").includes("never above 30"));
check("generation stores via buildAnalysis, no new row type", read("src/lib/ai/generate.ts").includes("buildAnalysis(output)") && !read("src/lib/marketPredictions.ts").includes('marketType: "CORRECT_SCORE" }'));

// --- Malformed companion dropped, primary never sunk -----------------------
check("malformed: non-integer score dropped", sanitizeCorrectScore({ ...companion, home: 1.5 }) === null);
check("malformed: negative score dropped", sanitizeCorrectScore({ ...companion, away: -1 }) === null);
check("malformed: inflated confidence dropped, not clamped", sanitizeCorrectScore({ ...companion, confidence: 72 }) === null);
check("malformed: empty reasoning dropped", sanitizeCorrectScore({ ...companion, reasoning: "  " }) === null);
check("malformed: junk dropped", sanitizeCorrectScore("2-1") === null && sanitizeCorrectScore(null) === null);
const parsedBad = parsePredictionOutput(JSON.stringify({
  matchPreview: "Preview.", predictions: [primary], keyFactors: ["x"],
  correctScore: { home: "two", away: 1, confidence: 14, reasoning: "Because." },
}));
check("parse: malformed companion dropped, primary kept", parsedBad.correctScore === null && parsedBad.predictions[0].marketType === "DOUBLE_CHANCE");
const parsedGood = parsePredictionOutput(JSON.stringify({
  matchPreview: "Preview.", predictions: [primary], keyFactors: ["x"], correctScore: companion,
}));
check("parse: usable companion kept", parsedGood.correctScore?.home === 2 && parsedGood.correctScore?.confidence === 14);

// --- Consistency with primary pick + over/under call -----------------------
check("agrees: home-or-draw + over 2.5 with 2-1", correctScoreAgreesWith(companion, primary));
check("contradicts: away win scoreline vs home-or-draw", !correctScoreAgreesWith({ ...companion, home: 1, away: 2 }, primary));
check("contradicts: 1-0 vs over 2.5 call", !correctScoreAgreesWith({ ...companion, home: 1, away: 0 }, { ...primary, selection: { value: "HOME_OR_AWAY" } }));
check("agrees: BTTS no with 2-0, under 2.5", correctScoreAgreesWith(
  { ...companion, home: 2, away: 0 },
  { marketType: "BTTS", selection: { value: "NO" }, overUnderLine: 2.5, overUnderDirection: "UNDER" },
));
check("contradicts: draw-no-bet away with home win", !correctScoreAgreesWith(companion, { marketType: "DRAW_NO_BET", selection: { value: "AWAY" } }));
check("unknown primary market drops companion", usableCorrectScore(companion, [{ marketType: "OTHER", selection: null }]) === null);
const parsedContra = parsePredictionOutput(JSON.stringify({
  matchPreview: "Preview.", predictions: [primary], keyFactors: ["x"],
  correctScore: { home: 0, away: 2, confidence: 12, reasoning: "Away side stronger." },
}));
check("parse: contradicting companion dropped, primary kept", parsedContra.correctScore === null && parsedContra.predictions.length === 1);

// --- Hub mapping: published free rows only, paid excluded ------------------
const baseRow: CompanionSourceRow = {
  id: "row-free",
  category: "GENIUS",
  categories: [{ category: "GENIUS" }, { category: "FEATURED" }],
  provenance: "STANDARD_CURATED",
  marketType: "DOUBLE_CHANCE",
  selection: { value: "HOME_OR_DRAW" },
  market: "Double Chance",
  pick: "Arsenal or Draw",
  confidence: 72,
  reasoning: "Primary reasoning.",
  odds: 1.4,
  ouLine: 2.5,
  ouDirection: "OVER",
  homeTeam: "Arsenal",
  awayTeam: "Chelsea",
  fixtureApiId: 12345,
  kickoff: new Date("2026-12-30T15:00:00Z"),
  finalHomeScore: null,
  finalAwayScore: null,
  analysisJson: stored,
  publishedAt: new Date("2026-12-30T08:00:00Z"),
};
const hub = mapCorrectScoreRows([baseRow]);
check("hub maps companion into row shape", hub.length === 1 && hub[0].marketType === "CORRECT_SCORE" && hub[0].market === "Correct Score"
  && hub[0].pick === "Arsenal 2-1 Chelsea" && hub[0].confidence === 14 && hub[0].reasoning === companion.reasoning);
check("hub row carries no primary odds", hub[0].odds === null);
check("hub row payload does not leak companion twice", !(hub[0].analysisJson as { correctScore?: unknown } | null)?.correctScore);
check("hub outcome pending before final score", hub[0].outcome === "PENDING");
check("hub outcome won from final score", mapCorrectScoreRows([{ ...baseRow, finalHomeScore: 2, finalAwayScore: 1 }])[0].outcome === "WON");
check("hub outcome lost from final score", mapCorrectScoreRows([{ ...baseRow, finalHomeScore: 1, finalAwayScore: 1 }])[0].outcome === "LOST");
check("outcome helper pending without scores", correctScoreOutcome(companion, null, null) === "PENDING");
check("paid: VIP-tagged row excluded", mapCorrectScoreRows([{ ...baseRow, id: "vip", category: "VIP", categories: [{ category: "VIP" }] }]).length === 0);
check("paid: Premium tag among others excluded", mapCorrectScoreRows([{ ...baseRow, id: "prem", categories: [{ category: "GENIUS" }, { category: "PREMIUM" }] }]).length === 0);
check("paid: paid-only provenance excluded", mapCorrectScoreRows([{ ...baseRow, id: "paid-only", provenance: "VIP_GENERATED" }]).length === 0);
check("row without companion does not appear (no backfill)", mapCorrectScoreRows([{ ...baseRow, id: "old", analysisJson: { v: 1, keyFactors: ["x"] } }]).length === 0);
check("hidden combo leg is not a source", mapCorrectScoreRows([{ ...baseRow, id: "leg", categories: [{ category: "SAME_GAME_DOUBLE" }] }]).length === 0);
check("one hub row per fixture", mapCorrectScoreRows([baseRow, { ...baseRow, id: "row-goals", provenance: "GOALS_GENERATED", category: "GOALS", categories: [{ category: "GOALS" }] }]).length === 1);
check("ordinary row speaks over goals row for a fixture", mapCorrectScoreRows([
  { ...baseRow, id: "row-goals", provenance: "GOALS_GENERATED", category: "GOALS", categories: [{ category: "GOALS" }], publishedAt: new Date("2026-12-30T09:00:00Z") },
  baseRow,
])[0].id === "row-free");
check("hand-entered correct-score row still surfaces", mapCorrectScoreRows([{
  ...baseRow, id: "manual", marketType: "CORRECT_SCORE", selection: { home: 1, away: 0 },
  pick: "Arsenal 1-0 Chelsea", confidence: 18, reasoning: "Tight home win expected.", analysisJson: null,
}])[0]?.pick === "Arsenal 1-0 Chelsea");
check("stale companion contradicting edited primary dropped at read", mapCorrectScoreRows([{
  ...baseRow, id: "edited", selection: { value: "AWAY_OR_DRAW" },
}]).length === 0);
const column = companionMap(hub);
check("today/featured column map reuses hub rows", lookupCompanion(column, baseRow)?.score === "2-1");
check("column lookup by names alone finds fixture-id-sourced companion",
  lookupCompanion(column, { ...baseRow, fixtureApiId: null })?.score === "2-1");

// --- One match, mixed identities: never two scorelines (31 Dec 2026) -------
const saintsFeatured: CompanionSourceRow = {
  ...baseRow, id: "saints-featured", category: "FEATURED", categories: [{ category: "FEATURED" }],
  marketType: "BTTS", selection: { value: "NO" }, ouLine: 6.5, ouDirection: "OVER",
  homeTeam: "The New Saints", awayTeam: "Holywell", fixtureApiId: 1576059,
  kickoff: new Date("2026-12-31T12:30:00Z"), publishedAt: new Date("2026-12-31T08:00:00Z"),
  analysisJson: { v: 1, keyFactors: ["x"], correctScore: { home: 7, away: 0, confidence: 7, reasoning: "One-sided." } },
};
const saintsBanker: CompanionSourceRow = {
  ...baseRow, id: "saints-banker", category: "BANKER", categories: [{ category: "BANKER" }],
  marketType: "DOUBLE_CHANCE", selection: { value: "HOME_OR_DRAW" }, ouLine: 2.5, ouDirection: "OVER",
  homeTeam: "The New Saints", awayTeam: "Holywell", fixtureApiId: null,
  kickoff: new Date("2026-12-31T13:30:00Z"), publishedAt: new Date("2026-12-31T07:00:00Z"),
  analysisJson: { v: 1, keyFactors: ["x"], correctScore: { home: 3, away: 0, confidence: 12, reasoning: "Comfortable home win." } },
};
const saintsHub = mapCorrectScoreRows([saintsFeatured, saintsBanker]);
check("mixed identity + absurd 7-0: one hub row, the 3-0", saintsHub.length === 1 && saintsHub[0].pick === "The New Saints 3-0 Holywell");
check("mixed identity dedupe holds without the absurd guard", mapCorrectScoreRows([
  { ...saintsFeatured, ouLine: 3.5, analysisJson: { v: 1, keyFactors: ["x"], correctScore: { home: 4, away: 0, confidence: 9, reasoning: "One-sided." } } },
  saintsBanker,
]).length === 1);
check("team-id pair merges despite a name variant", mapCorrectScoreRows([
  { ...saintsBanker, id: "ids-a", homeTeamApiId: 101, awayTeamApiId: 202 },
  { ...saintsBanker, id: "ids-b", homeTeam: "New Saints", homeTeamApiId: 101, awayTeamApiId: 202, publishedAt: new Date("2026-12-31T09:00:00Z") },
]).length === 1);
check("same pairing on a different Lagos day stays two matches", mapCorrectScoreRows([
  baseRow,
  { ...baseRow, id: "next-day", fixtureApiId: null, kickoff: new Date("2026-12-31T15:00:00Z") },
]).length === 2);

// --- Absurd scoreline guard -------------------------------------------------
check("absurd: 7-0 forced by Over 6.5 + BTTS No dropped", usableCorrectScore(
  { home: 7, away: 0, confidence: 7, reasoning: "One-sided." },
  [{ marketType: "BTTS", selection: { value: "NO" }, overUnderLine: 6.5, overUnderDirection: "OVER" }],
) === null);
check("absurd: six total goals dropped", usableCorrectScore(
  { home: 4, away: 2, confidence: 8, reasoning: "Open game." },
  [{ marketType: "OVER_UNDER", selection: { line: 3.5, direction: "OVER" } }],
) === null);
check("five total goals still usable", usableCorrectScore(
  { home: 5, away: 0, confidence: 8, reasoning: "One-sided." },
  [{ marketType: "BTTS", selection: { value: "NO" }, overUnderLine: 3.5, overUnderDirection: "OVER" }],
)?.home === 5);
check("hand-entered extreme scoreline still surfaces", mapCorrectScoreRows([{
  ...baseRow, id: "manual-7-0", marketType: "CORRECT_SCORE", selection: { home: 7, away: 0 },
  pick: "Arsenal 7-0 Chelsea", confidence: 6, reasoning: "Entered on purpose.", analysisJson: null,
}])[0]?.pick === "Arsenal 7-0 Chelsea");
check("prompt carries the five-goal cap", read("src/lib/ai/analysis.ts").includes("more than five total goals"));

// --- Scans include companion reasoning --------------------------------------
check("certainty scan catches companion wording", scanDraftForCertainty({ reasoning: "A guaranteed 2-1 win." }).length > 0);
check("voice scan catches companion wording", scanDraftForInternalTerminology({ reasoning: "In line with the Genius tier calibration, 2-1." }).length > 0);
const analysisSrc = read("src/lib/ai/analysis.ts");
check("analysis scans companion and drops it alone", analysisSrc.includes("scanDraftForCertainty(scan)") && analysisSrc.includes("correctScore: null"));
check("generation scan input includes companion reasoning", read("src/lib/ai/generate.ts").includes("output.correctScore?.reasoning"));
check("claim scan includes companion reasoning", read("src/lib/ai/evidenceClaims.ts").includes("output.correctScore?.reasoning"));
check("hub query is published free rows, not correct-score rows", read("src/lib/marketPredictions.ts").includes("FREE_TIERS_ONLY, status: \"PUBLISHED\"")
  && read("src/lib/marketPredictions.ts").includes("mapCorrectScoreRows(rows)"));

process.exit(fail ? 1 : 0);
