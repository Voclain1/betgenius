/**
 * Reader clarity (src/lib/ai/readerClarity.ts) and its place in the shared
 * post-call checks. Built from problems found in the 1 Dec 2026 review of
 * published free picks. Pure, no database, no model call.
 *
 *   npx tsx scripts/check-reader-clarity.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyReaderClarity, argueDifferentPairing, initialledNames, surnamesOnly, offPickSentences, DATA_CAVEAT } from "../src/lib/ai/readerClarity";
import { checkPredictionOutput, lowerRiskPickBlock } from "../src/lib/ai/analysis";
import type { MatchDigest } from "../src/lib/ai/digest";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };

// ── 1. initials → surnames, only for names the evidence spells that way ──────
{
  const evidence = JSON.stringify({ coach: { name: "L. Baines" }, keyPlayers: [{ name: "K. De Bruyne" }, { name: "J. P. Smith" }], league: "Superliga", h2h: [{ home: "F.C. Copenhagen" }] });
  const names = initialledNames(evidence);
  ok(names.includes("L. Baines") && names.includes("K. De Bruyne"), "finds initial-and-surname names in the evidence");
  eq(surnamesOnly("L. Baines's side have won three in a row, with K. De Bruyne creating most chances.", names), "Baines's side have won three in a row, with De Bruyne creating most chances.", "initials become surnames");
  eq(surnamesOnly("F.C. Copenhagen arrive in form.", names), "F.C. Copenhagen arrive in form.", "club initials are never touched");
  eq(surnamesOnly("A. Smith scored twice.", names), "A. Smith scored twice.", "a name the evidence does not spell that way is left alone");
  eq(surnamesOnly("R. Charleroi host Genk.", ["R. Charleroi"], ["R. Charleroi"]), "R. Charleroi host Genk.", "the fixture's own team names are protected");
}
// ── 2. caveats about the information ─────────────────────────────────────────
for (const s of [
  "These early-season figures should be treated as indicative only.",
  "The sample is small, so this should be read with caution.",
  "It is a limited sample, but the trend is clear.",
  "The data is limited for the visitors.",
  "The numbers may not fully reflect their quality.",
  "The sample for Brühl is small, so the pick rests on the overall pattern.",
  "Waalwijk have scored in every recent game except the one not yet recorded.",
  "The cup format in the data does not show a round, so this is a single meeting.",
  "Cambuur's team news lists Amofa, though that report is dated 28 November.",
]) ok(DATA_CAVEAT.test(s), "caveat caught: " + s);
for (const s of [
  "Only five games into the season, they are unbeaten.",
  "They were cautious away from home, drawing three times.",
  "Bilbao have kept a clean sheet in four of their last six.",
  "Their record this season has been recorded across 14 games.",
]) ok(!DATA_CAVEAT.test(s), "football is not a caveat: " + s);

// ── 2b. phrase fixes keep the fact and drop the commentary (Bayern v Hertha, 1 Dec) ──
{
  const { fixPhrases } = require("../src/lib/ai/readerClarity");
  eq(fixPhrases("They have won nine of the ten meetings in the sample, with one draw and no defeats."), "They have won nine of the ten meetings, with one draw and no defeats.", "'in the sample' dropped, the fact kept");
  eq(fixPhrases("Their away cup record is thinner, with one win and one draw from two games, so the sample is still small."), "Their away cup record is thinner, with one win and one draw from two games.", "', so the sample is still small' dropped");
  eq(fixPhrases("Team news dated 28 November lists Kane and Neuer as injured."), "The latest team news lists Kane and Neuer as injured.", "no list dates");
  eq(fixPhrases("Amofa is out as of 28 November with a knee injury."), "Amofa is out with a knee injury.", "no 'as of' dates");
  eq(fixPhrases("Brühl's biggest away win in the data was 6-0."), "Brühl's biggest away win was 6-0.", "no 'in the data'");
  eq(fixPhrases("He joined in the summer of 2023 and scored on 4 May."), "He joined in the summer of 2023 and scored on 4 May.", "ordinary dates are untouched");
  ok(DATA_CAVEAT.test(fixPhrases("Cambuur list Amofa, though that report is dated 28 November.")), "a sentence that exists only to date the report is still removed");
}
// ── 3. commentary on a market that is not the pick ───────────────────────────
{
  const r = "Eldense have lost once at home. The low-scoring meetings also tilt toward Under 2.5. Their defence supports the under call.";
  eq(offPickSentences(r, "DOUBLE_CHANCE"), ["The low-scoring meetings also tilt toward Under 2.5.", "Their defence supports the under call."], "off-pick goals talk found in a result pick");
  eq(offPickSentences(r, "OVER_UNDER"), [], "...but is the point of a goals pick");
  eq(offPickSentences("Both teams to score also looks likely given their records.", "MATCH_WINNER").length, 1, "BTTS pitched in a result pick");
  for (const s of ["Four of their last five went over 2.5 goals.", "They sit three points over the drop zone.", "They have scored in each of their last eight home games.", "Form points to Lyon, who have won four in a row."])
    eq(offPickSentences(s, "DOUBLE_CHANCE"), [], "evidence, not a market pitch: " + s);
}
// ── 4. double chance: the text must argue for the pairing we sell ───────────
{
  const home = "Eldense", away = "Tenerife";
  ok(argueDifferentPairing("Backing Tenerife or a draw looks the sound route, as Eldense have struggled.", "HOME_OR_AWAY", home, away), "the Eldense v Tenerife mismatch is caught");
  ok(!argueDifferentPairing("Eldense or Tenerife to win covers both sides; a draw is the risk.", "HOME_OR_AWAY", home, away), "the right pairing passes");
  ok(!argueDifferentPairing("Tenerife or a draw is the call: they are unbeaten in six away.", "AWAY_OR_DRAW", home, away), "an AWAY_OR_DRAW pick may say so");
  ok(!argueDifferentPairing("Tenerife are unbeaten in six away.", "AWAY_OR_DRAW", home, away), "no pairing named: nothing to judge");
  ok(!argueDifferentPairing("Tenerife or a draw is the call, though Eldense or a draw was close.", "AWAY_OR_DRAW", home, away), "naming its own pairing as well is fine");
}
// ── 5. the whole pass ───────────────────────────────────────────────────────
{
  const out = {
    matchPreview: "L. Baines's side are unbeaten in four. These figures should be treated as indicative only.",
    keyFactors: ["Home side unbeaten in four"],
    predictions: [
      { marketType: "DOUBLE_CHANCE", selection: { value: "HOME_OR_AWAY" }, confidence: 76, reasoning: "Tenerife or a draw looks right. Eldense have lost once at home." },
      { marketType: "MATCH_WINNER", selection: { value: "HOME" }, confidence: 70, reasoning: "Eldense have won four of five at home. That also tilts toward Under 2.5. A late away goal is the risk." },
    ],
  };
  const r = applyReaderClarity(out, { home: "Eldense", away: "Tenerife", evidenceText: JSON.stringify({ coach: { name: "L. Baines" } }) });
  eq(r.output.matchPreview, "Baines's side are unbeaten in four.", "preview: surname, caveat removed");
  eq(r.dropped, [0], "the double-chance pick arguing a different pairing is dropped");
  eq(r.output.predictions!.map((p) => p.marketType), ["MATCH_WINNER"], "...and the honest pick stays");
  eq(r.output.predictions![0].reasoning, "Eldense have won four of five at home. A late away goal is the risk.", "off-pick sentence removed");
  ok(!r.emptied, "a pick survives");
  ok(applyReaderClarity({ predictions: [out.predictions[0]] }, { home: "Eldense", away: "Tenerife", evidenceText: "" }).emptied, "no pick left: rejected");
}
// ── 6. wired into the shared post-call checks, for every provider and rewrite ──
{
  const digest = { fixture: { home: "Eldense", away: "Tenerife", league: "Primera RFEF", kickoff: "2026-12-01T15:00:00Z" }, teams: {}, coverage: {} } as unknown as MatchDigest;
  const usage = { promptTokens: 1, outputTokens: 1, totalTokens: 2 };
  const res = checkPredictionOutput(digest, "t", { output: { matchPreview: "Eldense are unbeaten at home.", keyFactors: [], predictions: [{ marketType: "MATCH_WINNER", selection: { value: "HOME" }, confidence: 70, reasoning: "Eldense have won four of five. The small sample is a caveat. A late goal is the risk.", overUnderLine: 2.5, overUnderDirection: "UNDER" }] }, usage, model: "m" } as never);
  eq((res.output as any).predictions[0].reasoning, "Eldense have won four of five. A late goal is the risk.", "checkPredictionOutput applies reader clarity");
  let err: any = null;
  try { checkPredictionOutput(digest, "t", { output: { matchPreview: "x", keyFactors: [], predictions: [{ marketType: "DOUBLE_CHANCE", selection: { value: "HOME_OR_AWAY" }, confidence: 76, reasoning: "Tenerife or a draw looks right.", overUnderLine: 2.5, overUnderDirection: "UNDER" }] }, usage, model: "m" } as never); } catch (e) { err = e; }
  ok(err?.name === "PickConsistencyError" && err.usage === usage && err.model === "m", "a draft left with no consistent pick is rejected, carrying its spend");
  const src = readFileSync("src/lib/ai/analysis.ts", "utf8");
  ok(/const clear = applyReaderClarity\(cleaned\.output/.test(src), "runs after the evidence checks");
}
// ── 7. paid prompt: confirmable markets first ───────────────────────────────
{
  const block = lowerRiskPickBlock([]);
  const first = block.indexOf("FIRST, the markets"), then = block.indexOf("THEN, as extras");
  ok(first > 0 && then > first, "confirmable markets are listed before the extras");
  const firstList = block.slice(first, then), extras = block.slice(then, block.indexOf("PRICE MATTERS"));
  ok(["DOUBLE_CHANCE", "DRAW_NO_BET", "MATCH_WINNER", "OVER_UNDER", "BTTS"].every((m) => firstList.includes(m)), "...first: every market the price check can confirm");
  ok(["WIN_EITHER_HALF", "TEAM_TOTAL"].every((m) => extras.includes(m) && !firstList.includes(m)), "...then win either half and team totals, as extras");
  ok(/never replace a suitable market from the first list/.test(block), "extras never displace a confirmable market");
}
console.log(`PASS: reader clarity — ${n} assertions`);
