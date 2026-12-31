/**
 * Price policy (src/lib/marketPricePolicy.ts, src/lib/reviewQueue.ts): a pick
 * under 1.10 is "too short" and blocks publication of a generated pick; team
 * totals are judged on their exact quoted line (unquoted still blocks); the
 * prompt menu lists real quotes only.
 * Pure, no database.
 *
 * Run: npx tsx scripts/check-market-price-policy.ts
 */
export {};
import { betterMarketBlock, explainRanking, pricedOptions, priceVerdict, rankDrafts, MIN_USEFUL_ODDS } from "../src/lib/marketPricePolicy";
import { directedOptions, isAdminDirected, sameDirectedMarket, validDirectedMarket } from "../src/lib/directedMarkets";
import { mandatoryDirectionBlock } from "../src/lib/houseVoice";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyQueueRow, publishPriceProblem, type QueueRow } from "../src/lib/reviewQueue";
import type { FixtureOdds } from "../src/lib/odds";

let failures = 0;
function check(name: string, ok: boolean, got?: unknown) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || got === undefined ? "" : `  (got ${JSON.stringify(got)})`}`);
  if (!ok) failures++;
}
const sel = (value: string, median: number, bookmakers = 8) => ({ value, best: median + 0.02, median, bookmakers, bestBookmaker: "x" });
const odds: FixtureOdds = {
  bookmakerCount: 8, update: null,
  markets: [
    { market: "Match Winner", selections: [sel("Home", 1.3), sel("Draw", 5.5), sel("Away", 9)] },
    { market: "Double Chance", selections: [sel("Home/Draw", 1.04), sel("Draw/Away", 3.4), sel("Home/Away", 1.15)] },
    { market: "Goals Over/Under", selections: [sel("Over 0.5", 1.06), sel("Over 1.5", 1.3), sel("Under 4.5", 1.08, 2)] },
  ],
};
const dc = (value: string) => ({ value });

check("min useful odds is 1.10", MIN_USEFUL_ODDS === 1.1);
check("Double Chance at 1.04 is too short and blocks", (() => { const v = priceVerdict(odds, "DOUBLE_CHANCE", dc("HOME_OR_DRAW")); return v.status === "TOO_SHORT" && v.blocksPublication; })());
check("Match Winner at 1.30 is good", priceVerdict(odds, "MATCH_WINNER", dc("HOME")).status === "GOOD");
check("Over 1.5 at 1.30 is good", priceVerdict(odds, "OVER_UNDER", { line: 1.5, direction: "OVER" }).status === "GOOD");
check("Home/Away at 1.15 is low but allowed", (() => { const v = priceVerdict(odds, "DOUBLE_CHANCE", dc("HOME_OR_AWAY")); return v.status === "LOW" && !v.blocksPublication; })());
check("an unquoted team total still blocks", (() => { const v = priceVerdict(odds, "TEAM_TOTAL", { side: "AWAY", line: 2.5, direction: "UNDER" }); return v.status === "NO_PRICE" && v.blocksPublication; })());
const ttOdds: FixtureOdds = { bookmakerCount: 9, update: null, markets: [
  { market: "Total - Home", selections: [sel("Over 1.5", 1.24, 9), sel("Under 1.5", 3.6, 9), sel("Over 2.5", 3.1, 9), sel("Under 2.5", 1.03, 9)] },
  { market: "Total - Away", selections: [sel("Over 1.5", 1.15, 2), sel("Under 1.5", 4.8, 2)] },
]};
check("team total at a real 1.24 is good and publishable", (() => { const v = priceVerdict(ttOdds, "TEAM_TOTAL", { side: "HOME", line: 1.5, direction: "OVER" }); return v.status === "GOOD" && !v.blocksPublication && v.median === 1.24; })());
check("team Under 2.5 at 1.03 is too short and blocks", (() => { const v = priceVerdict(ttOdds, "TEAM_TOTAL", { side: "HOME", line: 2.5, direction: "UNDER" }); return v.status === "TOO_SHORT" && v.blocksPublication; })());
check("team total quoted by under 3 bookmakers blocks as unverifiable", (() => { const v = priceVerdict(ttOdds, "TEAM_TOTAL", { side: "AWAY", line: 1.5, direction: "OVER" }); return v.status === "NO_PRICE" && v.blocksPublication; })());
check("menu labels team totals with the team and never offers Over 2.5", (() => { const o = pricedOptions(ttOdds, "Brighton", "Man Utd"); return o.some((x) => x.label === "Brighton Over 1.5 goals") && !o.some((x) => x.value === "Over 2.5"); })(), pricedOptions(ttOdds, "Brighton", "Man Utd"));
check("no odds on file: no price, does not block", (() => { const v = priceVerdict(null, "MATCH_WINNER", dc("HOME")); return v.status === "NO_PRICE" && !v.blocksPublication; })());

const opts = pricedOptions(odds, "Wolves", "Lincoln");
check("menu excludes selections under 1.10", !opts.some((o) => o.median < 1.1), opts);
check("menu excludes selections quoted by under 3 bookmakers", !opts.some((o) => o.value === "Under 4.5"), opts);
check("menu is highest price first", opts.every((o, i) => i === 0 || opts[i - 1].median >= o.median), opts);
check("menu names the team", opts.some((o) => o.label === "Wolves to win"), opts);
const block = betterMarketBlock(odds, "Wolves", "Lincoln");
check("prompt block lists real quotes and allows only menu-shown team totals", /Wolves to win — 1\.30/.test(block) && /team total is allowed only when the menu/.test(block), block);
check("no usable quote: no prompt block", betterMarketBlock(null, "A", "B") === "");

const row = (over: Partial<QueueRow>): QueueRow => ({ id: "p1", marketType: "DOUBLE_CHANCE", selection: dc("HOME_OR_DRAW"), market: "Double Chance", pick: "Wolves or Draw", confidence: 74,
  homeTeam: "Wolves", awayTeam: "Lincoln", leagueName: "Championship", kickoff: new Date("2026-11-28T16:00:00Z"), contextComplete: true, aiJobId: "job1", createdAt: new Date(), ...over });
const now = new Date("2026-11-26T00:00:00Z");
const bad = classifyQueueRow(row({}), odds, now);
check("generated pick at 1.04 needs attention and names better options", bad.problems.length === 1 && bad.betterOptions.some((o) => o.startsWith("Wolves to win")), bad);
check("fair pick with evidence is ready", classifyQueueRow(row({ marketType: "MATCH_WINNER", selection: dc("HOME"), pick: "Wolves" }), odds, now).problems.length === 0);
check("thin evidence needs attention", classifyQueueRow(row({ marketType: "MATCH_WINNER", selection: dc("HOME"), contextComplete: false }), odds, now).problems.length === 1);
check("a hand-written short pick is the admin's call, not blocked", classifyQueueRow(row({ aiJobId: null }), odds, now).problems.length === 0 && publishPriceProblem(row({ aiJobId: null }), odds) === null);
check("publish guard blocks a generated short pick", publishPriceProblem(row({}), odds) != null);

// ── Intelligent choice among candidates ───────────────────────────────────
const d = (marketType: string, selection: unknown, confidence: number) => ({ marketType, selection, confidence });
const odds2: FixtureOdds = {
  bookmakerCount: 8, update: null,
  markets: [
    { market: "Match Winner", selections: [sel("Home", 1.45), sel("Draw", 4.5), sel("Away", 6.5)] },
    { market: "Double Chance", selections: [sel("Home/Draw", 1.04), sel("Draw/Away", 2.6), sel("Home/Away", 1.3)] },
    { market: "Goals Over/Under", selections: [sel("Over 1.5", 1.28), sel("Over 2.5", 1.9), sel("Under 2.5", 1.9)] },
  ],
};
const dcShort = d("DOUBLE_CHANCE", dc("HOME_OR_DRAW"), 90), win = d("MATCH_WINNER", dc("HOME"), 70), over15 = d("OVER_UNDER", { line: 1.5, direction: "OVER" }, 74), weh = d("WIN_EITHER_HALF", dc("HOME"), 72);
const order = (ds: ReturnType<typeof d>[]) => rankDrafts(odds2, ds).map((r) => r.draft.marketType + (r.draft.marketType === "OVER_UNDER" ? "1.5" : ""));
check("rank: a too-short pick is last however confident the model is", order([dcShort, win, over15]).at(-1) === "DOUBLE_CHANCE", order([dcShort, win, over15]));
check("rank: the model's confidence cannot beat the market (90% DC at 1.04 does not lead)", order([dcShort, win])[0] === "MATCH_WINNER");
check("rank: a priced 1.20+ pick beats an unverifiable one even if more confident", order([weh, over15])[0] === "OVER_UNDER1.5", order([weh, over15]));
check("rank: order does not depend on the model's own order", JSON.stringify(order([win, over15, dcShort])) === JSON.stringify(order([dcShort, over15, win])));
check("rank: weak (under 55% blended) sorts after a stronger pick", rankDrafts(odds2, [d("OVER_UNDER", { line: 2.5, direction: "OVER" }, 40), win])[0].draft.marketType === "MATCH_WINNER");
const ex = explainRanking(rankDrafts(odds2, [dcShort, win, over15]), (x) => x.marketType);
check("rank: the explanation names the choice and why the short one was passed over", /^Chose /.test(ex) && /DOUBLE_CHANCE \(price too short\)/.test(ex), ex);
check("rank: no odds on file still returns an order (by confidence)", rankDrafts(null, [d("MATCH_WINNER", dc("HOME"), 60), d("BTTS", { value: "YES" }, 80)])[0].draft.marketType === "BTTS");

// ── Ordered markets ────────────────────────────────────────────────────────
const dOpts = directedOptions("Wolves", "Lincoln");
check("directed: the picker offers the markets an admin asks for, named with the teams", dOpts.some((o) => o.label.includes("Wolves")) && dOpts.some((o) => o.marketType === "TEAM_TOTAL") && dOpts.some((o) => o.marketType === "OVER_UNDER" && (o.selection as { line: number }).line === 1.5));
check("directed: every offered market is valid and accepted", dOpts.every((o) => validDirectedMarket(o)));
check("directed: an invented market is refused", !validDirectedMarket({ marketType: "OVER_UNDER", selection: { line: 9.5, direction: "OVER" } }) && !validDirectedMarket({ marketType: "CORRECT_SCORE", selection: { home: 1, away: 0 } }));
check("directed: same-market comparison is exact", sameDirectedMarket({ marketType: "MATCH_WINNER", selection: { value: "HOME" } }, win) && !sameDirectedMarket(dcShort, win));
check("directed: a job is recognised as admin-directed only by its marker", isAdminDirected(JSON.stringify({ rewriteOf: "x", directedMarket: { marketType: "TEAM_TOTAL", selection: {} } })) && !isAdminDirected(JSON.stringify({ rewriteOf: "x", reviewerNote: "n" })) && !isAdminDirected(null) && !isAdminDirected("not json"));
const tt = { side: "AWAY", line: 1.5, direction: "OVER" };
const ttRow = row({ marketType: "TEAM_TOTAL", selection: tt, pick: "Lincoln over 1.5" });
check("directed: an unpriced team total the admin ordered is not blocked", publishPriceProblem({ ...ttRow, jobPrompt: JSON.stringify({ directedMarket: { marketType: "TEAM_TOTAL", selection: tt } }) }, odds) === null);
check("directed: the same team total NOT ordered by an admin is still blocked", publishPriceProblem({ ...ttRow, jobPrompt: null }, odds) != null);
check("directed: a KNOWN short price stays blocked even when ordered", publishPriceProblem({ ...row({}), jobPrompt: JSON.stringify({ directedMarket: { marketType: "DOUBLE_CHANCE", selection: dc("HOME_OR_DRAW") } }) }, odds) != null);
check("directed: the queue does not flag an ordered unpriced team total", classifyQueueRow({ ...ttRow, jobPrompt: JSON.stringify({ directedMarket: { marketType: "TEAM_TOTAL", selection: tt } }) }, odds, now).problems.length === 0);

const order1 = mandatoryDirectionBlock("lead with their away form", { label: "Match goals: Over 1.5", marketType: "OVER_UNDER", selection: { line: 1.5, direction: "OVER" } });
check("order: calls itself an order and fixes the market", /THIS IS AN ORDER/.test(order1) && /FIXED PICK: Match goals: Over 1.5/.test(order1) && /marketType "OVER_UNDER"/.test(order1) && /"line":1\.5/.test(order1));
check("order: carries the instruction and says to follow it literally", /lead with their away form/.test(order1) && /Follow it literally/.test(order1));
check("order: keeps the facts-only and silent-publication limits", /only facts that are in the data/.test(order1) && /never mention an administrator/.test(order1));
check("order: with no fixed market it does not name a pick", !/FIXED PICK/.test(mandatoryDirectionBlock("shorter", undefined)));

// Wiring (source patterns: these are the lines that make the order binding)
const rw = readFileSync(join(__dirname, "../src/lib/ai/rewrite.ts"), "utf8");
const an = readFileSync(join(__dirname, "../src/lib/ai/analysis.ts"), "utf8");
check("wiring: an ordered market is checked after the model answers, asked again once, then refused", /!drafts\.some\(isAllowed\)/.test(rw) && /allowed\.some\(\(m\) => sameDirectedMarket\(d, m\)\)/.test(rw) && /The model would not write/.test(rw));
check("wiring: a re-pick is ranked, not first-fit", /rankDrafts\(odds, drafts\)/.test(rw) && !/drafts\.find\(clears\) \?\? drafts\[0\]/.test(rw));
check("wiring: the order is the last thing in the prompt", /\$\{marketInstruction\}\$\{directiveBlock\}`;/.test(an));
check("wiring: the ordered market is recorded on the job for the publish check", /allowed\.length \? \{ directedMarket: \{ marketType: draft\.marketType/.test(rw));

console.log(failures ? `\n${failures} failed` : "\nPrice policy checks passed");
if (failures) process.exit(1);
