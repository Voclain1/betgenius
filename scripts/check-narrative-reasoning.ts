/**
 * Narrative reasoning standard (owner direction, 26 Dec 2026): authentic,
 * easy to understand, fact -> meaning -> risk -> verdict, no stat dump,
 * and NO extra generation cost — shorter prompt, shorter output targets,
 * local deterministic lint, never a retry for style.
 *
 *   npx tsx scripts/check-narrative-reasoning.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { editorialStandardsBlock } from "../src/lib/houseVoice";
import { applyNarrativeLint, narrativeIssues, PREVIEW_WORDS, verdictKeywords, wordCount } from "../src/lib/ai/narrativeLint";
import { buildSystemPrompt } from "../src/lib/ai/analysis";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };

// ── 1. The Newcastle v City fixture: before is flagged, after passes ────────
const evidence = JSON.stringify({
  table: { city: { position: 2, points: 31 }, newcastle: { position: 7, points: 25 } },
  cityAway: { played: 7, goalsFor: 13, goalsAgainst: 9 },
  newcastleHome: { played: 8, won: 2, drawn: 3, lost: 3, goalsFor: 10, goalsAgainst: 11 },
  scorers: { haaland: 13, barnes: 6 },
});
const before =
  "Newcastle welcome a Manchester City side six points above them in the Premier League table: City are second on 31 points, while Newcastle are seventh on 25. " +
  "City have scored 13 goals in seven away league games, while Newcastle have conceded 11 in eight at home. " +
  "Those attacking records point to a lively contest, though Newcastle's home results include three draws as well as two wins and three defeats.";
const beforeIssues = narrativeIssues({ matchPreview: before, evidenceText: evidence });
ok(beforeIssues.some((i) => i.code === "forced-phrase"), "before: stock phrases flagged (" + beforeIssues.map((i) => i.detail).join(", ") + ")");
ok(beforeIssues.some((i) => i.code === "stat-dump" || i.code === "sentence-too-long"), "before: stat-dump sentence flagged");

const afterReasoning =
  "City have the better attack, scoring 13 in seven away games with Haaland already on 13, so Newcastle will defend for long spells. " +
  "But City also give chances away, nine conceded in those seven, and Newcastle score enough at home, 10 in eight, for Barnes and company to trouble them. " +
  "The risk is a tight game where Newcastle sit in and the second goal never comes. " +
  "Both teams to score makes more sense than forcing a City win.";
const afterIssues = narrativeIssues({
  reasoning: afterReasoning,
  evidenceText: evidence,
  verdictWords: verdictKeywords("BTTS", { value: "YES" }, "Newcastle", "Manchester City"),
});
ok(afterIssues.length === 0, "after: fact->meaning->risk->verdict passes clean (" + JSON.stringify(afterIssues) + ")");
ok(wordCount(afterReasoning) >= 55 && wordCount(afterReasoning) <= 90, "after: inside the 55-90 word reasoning target");

// ── 2. Lint removes dump sentences only when honest prose remains ───────────
{
  const dump = "City are second on 31 points, Newcastle seventh on 25, with 13 scored and 11 conceded and 10 at home.";
  const good = "City score well away, so Newcastle will defend for long spells and chances should come at both ends. The risk is a tight, low game where the second goal never arrives. Both teams to score is the call.";
  const r = applyNarrativeLint({ predictions: [{ reasoning: `${dump} ${good}` }] });
  ok(!r.output.predictions![0].reasoning!.includes("31 points"), "stat-dump sentence removed");
  ok(r.output.predictions![0].reasoning!.includes("Both teams to score"), "verdict kept");
  const thin = applyNarrativeLint({ predictions: [{ reasoning: dump }] });
  ok(thin.output.predictions![0].reasoning === dump, "never empties a field: thin draft kept, no retry");
}

// ── 3. Verdict, risk and grounding checks ───────────────────────────────────
ok(narrativeIssues({ reasoning: "City are strong away. Newcastle are hard to beat at home.", verdictWords: verdictKeywords("BTTS", { value: "YES" }, "Newcastle", "Manchester City") })
  .some((i) => i.code === "verdict-missing"), "no verdict in last sentence flagged");
ok(narrativeIssues({ reasoning: "City score freely away and Newcastle score at home. Both teams to score is the call." })
  .some((i) => i.code === "risk-missing"), "no counterpoint flagged");
ok(narrativeIssues({ reasoning: "City have scored 47 away goals this season, though Newcastle defend well. Both teams to score is the call.", evidenceText: evidence })
  .some((i) => i.code === "ungrounded-number" && i.detail === "47"), "invented number flagged");
ok(!narrativeIssues({ reasoning: afterReasoning, evidenceText: evidence }).some((i) => i.code === "ungrounded-number"), "supplied numbers are grounded");

// ── 4. Prompt: standard present, shorter than before, no extra call ─────────
{
  const block = editorialStandardsBlock();
  ok(PREVIEW_WORDS.min === 80 && PREVIEW_WORDS.max === 180, "preview lint bounds track the 110-160 target");
  ok(block.length < 5756, `editorial block shorter than the old 5,756 chars (now ${block.length})`);
  for (const phrase of ["FACT -> WHAT IT MEANS -> RISK -> VERDICT", "110-160", "55-90", "Never invent tactics, injuries, lineups", "clear verdict naming the pick", "on paper"])
    ok(block.includes(phrase), "prompt carries: " + phrase);
  ok(!/\bAI\b|artificial intelligence/i.test(block), "no AI wording in the public-copy brief");
  const sys = buildSystemPrompt(["GENIUS"]);
  ok(sys.includes("FACT -> WHAT IT MEANS"), "standard reaches the shared system prompt");
  const analysis = readFileSync("src/lib/ai/analysis.ts", "utf8");
  ok(/applyNarrativeLint\(clear\.output\)/.test(analysis), "lint wired into checkPredictionOutput");
  ok(!/throw[^;]*narrative/i.test(analysis), "lint never rejects: no retry, no extra model call");
}
console.log(`PASS: narrative reasoning — ${n} assertions`);
