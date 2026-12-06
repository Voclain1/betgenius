/**
 * At most two free picks per match (src/lib/freeSingleCap.ts): what counts,
 * that the publish transaction refuses a third, that every publish path and
 * automatic lane goes through it, and that the generation lanes stop spending
 * model calls on a match that is already full. Pure, no database.
 *
 *   npx tsx scripts/check-free-single-cap.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assertFreeSingleRoom, countsAsFreeSingle, FREE_SINGLES_PER_MATCH, FreeSingleCapError, isFreeSingleCapError, publishedFreeSinglesOnMatch,
} from "../src/lib/freeSingleCap";
import { planFavouredTargets } from "../src/lib/favouredResultPass";
import { fullMatchIndex, sameMatch } from "../src/lib/fullMatches";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const src = (p: string) => readFileSync(p, "utf8");

// ── what counts ─────────────────────────────────────────────────────────────
eq(FREE_SINGLES_PER_MATCH, 2, "the owner's limit is two");
const free = (categories: string[], extra: Record<string, unknown> = {}) => ({ marketType: "DOUBLE_CHANCE", provenance: "STANDARD_CURATED", categories, ...extra });
ok(countsAsFreeSingle(free(["FEATURED"])), "a Featured single counts");
ok(countsAsFreeSingle(free(["GOALS"], { marketType: "OVER_UNDER", provenance: "GOALS_GENERATED" })), "a Goals pick counts");
ok(countsAsFreeSingle(free(["FEATURED", "GENIUS", "BANKER"])), "one pick in three free feeds counts once");
ok(countsAsFreeSingle(free(["FEATURED", "VIP"])), "a free pick that a paid tier also carries still shows free: counts");
ok(countsAsFreeSingle(free([{ category: "BET_OF_THE_DAY" }] as never)), "Bet of the Day counts (relation-shaped categories accepted)");
ok(!countsAsFreeSingle(free(["SAME_GAME_DOUBLE"], { marketType: "SAME_GAME_DOUBLE" })), "a Combo Bet does not count");
ok(!countsAsFreeSingle(free(["SAME_GAME_DOUBLE"], { marketType: "BTTS" })), "a hidden combo leg does not count");
ok(!countsAsFreeSingle(free(["VIP"], { provenance: "VIP_GENERATED" })), "a dedicated VIP pick does not count");
ok(!countsAsFreeSingle(free(["VIP", "PREMIUM"])), "a pick shown only to VIP/Premium does not count");

// ── the in-transaction refusal ──────────────────────────────────────────────
type R = { id: string; marketType: string; provenance: string | null; categories: { category: string }[] };
function fakeTx(published: R[]) {
  const locks: string[] = [];
  return {
    locks,
    prediction: { findMany: async (args: any) => published.filter((r) => r.id !== args.where.id.not) },
    $executeRaw: async (_q: TemplateStringsArray, ...v: unknown[]) => { locks.push(String(v[0])); },
  };
}
const pub = (id: string, cats: string[], extra: Partial<R> = {}): R => ({ id, marketType: "DOUBLE_CHANCE", provenance: "STANDARD_CURATED", categories: cats.map((category) => ({ category })), ...extra });
const me = { id: "me", fixtureApiId: 77, homeTeamApiId: 1, awayTeamApiId: 2, kickoff: new Date("2026-12-05T15:00:00Z"), marketType: "MATCH_WINNER", provenance: "STANDARD_CURATED", categories: ["FEATURED"] };
(async () => {
  {
    const tx = fakeTx([pub("a", ["FEATURED"]), pub("b", ["GOALS"])]);
    await assert.rejects(assertFreeSingleRoom(tx, me), (e) => e instanceof FreeSingleCapError && isFreeSingleCapError(e)); n++;
    ok(tx.locks.includes("fixture:77"), "the match is locked before counting (two lanes cannot both take the last slot)");
  }
  await assertFreeSingleRoom(fakeTx([pub("a", ["FEATURED"])]), me); n++; // one published: room for a second
  await assertFreeSingleRoom(fakeTx([pub("a", ["FEATURED"]), pub("d", ["SAME_GAME_DOUBLE"], { marketType: "SAME_GAME_DOUBLE" }), pub("v", ["VIP"], { provenance: "VIP_GENERATED" }), pub("l", ["SAME_GAME_DOUBLE"])]), me); n++;
  eq(await publishedFreeSinglesOnMatch(fakeTx([pub("a", ["FEATURED"]), pub("v", ["VIP"], { provenance: "VIP_GENERATED" })]), me), 1, "combos, hidden legs and paid picks never fill a free slot");
  {
    const tx = fakeTx([pub("a", ["FEATURED"]), pub("b", ["FEATURED"])]);
    await assertFreeSingleRoom(tx, { ...me, categories: ["VIP"], provenance: "VIP_GENERATED" }); n++; // paid tiers choose their own games
    await assertFreeSingleRoom(tx, { ...me, marketType: "SAME_GAME_DOUBLE", categories: ["SAME_GAME_DOUBLE"] }); n++; // combo bets are exempt
    eq(tx.locks, [], "exempt picks take no lock and are never refused");
  }
  eq(await publishedFreeSinglesOnMatch(fakeTx([pub("a", ["FEATURED"])]), { id: "x" }), 0, "a row with no match identity counts nothing");

  // ── generation stops at a full match ──────────────────────────────────────
  {
    const now = new Date("2026-12-03T10:00:00Z");
    const ledger = [{ matchKey: "541-100001-x", fixtureApiId: 5, leagueApiId: 140, leagueName: "La Liga", homeTeam: "Real Madrid", awayTeam: "X", kickoff: new Date(now.getTime() + 30 * 3_600_000), round: null }];
    const row = (cats: string[], status = "PUBLISHED") => ({ fixtureApiId: 5, homeTeamApiId: 541, awayTeamApiId: 100_001, kickoff: ledger[0].kickoff, status, provenance: "STANDARD_CURATED", marketType: "BTTS", selection: { value: "YES" }, fromPass: false, categories: cats });
    eq(planFavouredTargets({ ledger, rows: [row(["FEATURED"]), row(["GOALS"])], attempts: [], now, limit: 1 }).skipped, { MATCH_FULL: 1 }, "favoured pass: two free picks already published, no model call");
    eq(planFavouredTargets({ ledger, rows: [row(["FEATURED"]), row(["FEATURED"], "PENDING_REVIEW")], attempts: [], now, limit: 1 }).skipped, { MATCH_COVERED: 1 }, "...a pick still in review does not fill a slot, but the match is covered");
    eq(planFavouredTargets({ ledger, rows: [row(["SAME_GAME_DOUBLE"])], attempts: [], now, limit: 1 }).targets.length, 1, "...a combo leg alone does not cover the match");
  }

  // ── full-match page ───────────────────────────────────────────────────────
  {
    const k = new Date("2026-12-05T15:00:00Z");
    const id = (x: string, fx: number | null, cats: string[], extra: Record<string, unknown> = {}) => ({ id: x, fixtureApiId: fx, homeTeamApiId: 1, awayTeamApiId: 2, kickoff: k, marketType: "BTTS", provenance: "STANDARD_CURATED", categories: cats.map((category) => ({ category })), ...extra });
    ok(sameMatch(id("a", 9, []), id("b", null, [])), "same teams and exact kickoff is the same match, with or without a provider id");
    ok(!sameMatch(id("a", 9, []), id("b", 10, [], { homeTeamApiId: 3 })), "a different match is not");
    const published = [id("p1", 9, ["FEATURED"]), id("p2", 9, ["GOALS"]), id("p3", 9, ["SAME_GAME_DOUBLE"], { marketType: "SAME_GAME_DOUBLE" })];
    const idx = fullMatchIndex([id("w", 9, ["FEATURED"]), id("c", 9, ["SAME_GAME_DOUBLE"], { marketType: "SAME_GAME_DOUBLE" }), id("v", 9, ["VIP"], { provenance: "VIP_GENERATED" })], published);
    eq([...idx.keys()], ["w"], "only a waiting free pick is on a full match; a combo or paid pick waiting there is ordinary review");
    eq(idx.get("w")!.map((p) => p.id), ["p1", "p2"], "...shown beside the two free picks on the site (not the combo)");
    eq(fullMatchIndex([id("w", 9, ["FEATURED"])], published.slice(0, 1)).size, 0, "one published pick: not full, the pick stays in the review queue");
  }

  // ── wiring ────────────────────────────────────────────────────────────────
  const preds = src("src/lib/predictions.ts");
  ok(/await assertPublicationFixture\(locked, tx\);\s*if \(action === "PUBLISH" && opts\.replacing\) await archiveReplacedPick\(tx, locked, opts\.replacing, actorId\);\s*\/\/[^\n]*\n\s*if \(action === "PUBLISH"\) await assertFreeSingleRoom\(tx, locked\);\s*if \(action === "PUBLISH" && guard\)/.test(preds),
    "review action (bulk, Goals, Banker, favoured): a replacement archives first, then the cap, before any duplicate override");
  ok(/const full = await waitingOnFullMatches\(rows\);\s*const open = rows\.filter\(\(r\) => !full\.has\(r\.id\)\);/.test(src("src/lib/reviewQueue.ts")), "the review queue leaves out picks waiting on full matches");
  ok(/\{ replacing: replaceId \}/.test(src("src/lib/fullMatches.ts")) && /review\.relation !== "DISTINCT_MARKET"\) throw new DuplicateReviewRequired/.test(src("src/lib/fullMatches.ts")), "Replace is one transaction and never leaves a repeat or contradiction beside it");
  ok(/await assertPublicationFixture\(locked, tx\);\s*await assertFreeSingleRoom\(tx, locked\);\s*\/\/ One public FEATURED single/.test(preds), "early automatic publisher: capped");
  ok(/await assertPublicationFixture\(before, tx\);\s*\/\/[^\n]*\n\s*await assertFreeSingleRoom\(tx, before\);/.test(preds), "paid publisher: capped (a no-op for paid-only picks)");
  const single = src("src/app/api/admin/predictions/[id]/route.ts");
  ok(/if \(before\.status !== "PUBLISHED" \|\| !countsAsFreeSingle\(before\)\) await assertFreeSingleRoom\(tx, finalRow\);/.test(single) && /withGoalsCategory\(categoriesToWrite, effectiveMarket\)/.test(single), "single-pick admin route: checks the row as it will be saved");
  ok(/FreeSingleCapError\) return NextResponse\.json\(\{ error: FREE_SINGLE_CAP_MESSAGE/.test(single), "...and tells the admin why, in words");
  const bulk = src("src/app/api/admin/predictions/bulk/route.ts");
  ok(/isFreeSingleCapError\(err\)\) \{ results\.push\(\{ id: row\.id, ok: false, error: FREE_SINGLE_CAP_MESSAGE \}\)/.test(bulk), "bulk publish: refused with a readable reason");
  ok(/!countsAsFreeSingle\(\{ \.\.\.row, categories: current \}\) && countsAsFreeSingle\(\{ \.\.\.row, categories: next \}\)/.test(bulk), "bulk category edit: moving a paid pick into a free feed is capped too");
  for (const [file, re, what] of [
    ["src/lib/goalsPipeline.ts", /isFreeSingleCapError\(error\)\) return \{ published: false, blocks: \["MATCH_FULL"\] \}/, "Goals"],
    ["src/lib/bankerPass.ts", /isFreeSingleCapError\(error\)\) return \{ outcome: "held", blocks: \["MATCH_FULL"\] \}/, "Banker"],
    ["src/lib/favouredResultPass.ts", /isFreeSingleCapError\(error\)\) return \{ outcome: "held", blocks: \["MATCH_FULL"\] \}/, "favoured"],
    ["src/lib/vipPremiumPipeline.ts", /isFreeSingleCapError\(error\)\) return \{ published: false, blocks: \["MATCH_FULL"\]/, "VIP/Premium"],
    ["src/lib/generation/earlyPublication.ts", /message === "FREE_SINGLE_CAP_REACHED"\) report\.blocked\["match-full"\]/, "early"],
  ] as const) ok(re.test(src(file)), `${what} lane: a full match holds the pick in review, never a failed run or an archive`);
  ok(/skip\("MATCH_FULL"\)/.test(src("src/lib/goalsGeneration.ts")) && /skip\("MATCH_FULL"\)/.test(src("src/lib/bankerPass.ts")) && /skip\("MATCH_FULL"\)/.test(src("src/lib/favouredResultPass.ts")),
    "Goals, Banker and favoured planners spend no model call on a full match");

  console.log(`free-single cap: ${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
