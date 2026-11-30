/**
 * The combo pass (src/lib/comboPass.ts): which early-covered fixtures get a
 * same-game combo, the day targets it respects and when it may fetch. Pure.
 *
 *   npx tsx scripts/check-combo-pass.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planComboTargets, readComboAttempt, comboPassMayFetch, comboPassMode, COMBO_PASS_FETCH_HEADROOM, type ComboFixtureRow, type ComboLedgerRow } from "../src/lib/comboPass";
import { adaptiveComboTarget } from "../src/lib/comboQuota";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const NOW = new Date("2026-11-30T09:00:00Z");
const H = 3_600_000;
const kickoff = new Date(NOW.getTime() + 20 * H);

const fx = (i: number, kickoffIn = 20) => {
  const k = new Date(NOW.getTime() + kickoffIn * H);
  const key = `${1000 + i}-${2000 + i}-${k.toISOString().slice(0, 10)}`;
  const ledger: ComboLedgerRow = { matchKey: key, fixtureApiId: 9000 + i, leagueApiId: 39, leagueName: "Premier League", homeTeam: `H${i}`, awayTeam: `A${i}`, kickoff: k, round: null, status: "SUCCEEDED" };
  const row = (p: Partial<ComboFixtureRow> = {}): ComboFixtureRow => ({ fixtureApiId: 9000 + i, homeTeamApiId: 1000 + i, awayTeamApiId: 2000 + i, kickoff: k,
    status: "PUBLISHED", provenance: "STANDARD_CURATED", marketType: "DOUBLE_CHANCE", categories: ["FEATURED"], earlyLane: true, ...p });
  return { ledger, row };
};
const plan = (fixtures: Array<{ ledger: ComboLedgerRow; rows: ComboFixtureRow[] }>, attempts: Array<{ fixtureApiId: number | null; createdAt: Date }> = [], limit = 1) =>
  planComboTargets({ ledger: fixtures.map((f) => f.ledger), rows: fixtures.flatMap((f) => f.rows), attempts, now: NOW, limit });

{
  // A day with enough fixtures for a combo target of at least 6.
  const day = Array.from({ length: 24 }, (_, i) => fx(i + 1));
  const all = day.map((f) => ({ ledger: f.ledger, rows: [f.row()] }));
  const p = plan(all);
  eq(p.targets.length, 1, "one fixture per run");
  eq(p.dayTargets[kickoff.toISOString().slice(0, 10)]?.target ?? p.dayTargets[Object.keys(p.dayTargets)[0]].target, adaptiveComboTarget(24), "uses the existing per-day combo target");
  const a = fx(100);
  eq(plan([...all, { ledger: a.ledger, rows: [a.row(), a.row({ earlyLane: false })] }], [], 50).skipped.HAS_REGULAR_ASSESSMENT, 1, "a regular-generated fixture already had its combo-or-single decision");
  const withCombo = fx(101);
  eq(plan([...all, { ledger: withCombo.ledger, rows: [withCombo.row(), withCombo.row({ marketType: "SAME_GAME_DOUBLE", categories: ["SAME_GAME_DOUBLE"], earlyLane: false })] }], [], 50).skipped.HAS_COMBO, 1, "one combo per fixture");
  eq(plan([{ ledger: day[0].ledger, rows: [day[0].row()] }, ...all.slice(1)], [{ fixtureApiId: 9001, createdAt: NOW }]).targets[0].fixtureApiId !== 9001, true, "one attempt per fixture");
  // Day target already met by existing combos.
  const target = adaptiveComboTarget(24);
  const full = all.map((f, i) => (i < target ? { ledger: f.ledger, rows: [...f.rows, { ...f.rows[0], marketType: "SAME_GAME_DOUBLE", categories: ["SAME_GAME_DOUBLE"], earlyLane: false }] } : f));
  eq(plan(full).targets.length, 0, "no combo once the day already has its target");
  ok(plan(full).skipped.DAY_TARGET_MET! > 0, "...counted as DAY_TARGET_MET");
  eq(plan([{ ledger: fx(200, 60).ledger, rows: [fx(200, 60).row()] }]).skipped, { OUTSIDE_WINDOW: 1 }, "regular window only");
  eq(plan([{ ledger: fx(201).ledger, rows: [] }]).skipped, { NOT_YET_GENERATED: 1 }, "uncovered fixtures belong to ordinary generation");
  eq(plan([{ ledger: fx(202).ledger, rows: [fx(202).row({ provenance: "VIP_GENERATED", categories: ["VIP"] })] }]).skipped, { NOT_YET_GENERATED: 1 }, "a paid-only row is not coverage");
}
{
  ok(!comboPassMayFetch(300 + COMBO_PASS_FETCH_HEADROOM - 1, 300) && comboPassMayFetch(300 + COMBO_PASS_FETCH_HEADROOM, 300), "fetches only with headroom beyond the paid reserve; otherwise cached data");
  ok(comboPassMode({}) === "on" && comboPassMode({ COMBO_PASS_MODE: "off" }) === "off", "on by default, COMBO_PASS_MODE=off disables");
  eq(readComboAttempt(JSON.stringify({ intent: "REGULAR_COMBO", comboPass: true, fixtureApiId: 5 }), NOW)?.fixtureApiId, 5, "a combo-pass job is its attempt record");
  eq(readComboAttempt(JSON.stringify({ intent: "REGULAR_COMBO", fixtureApiId: 5 }), NOW), null, "ordinary combo jobs are not combo-pass attempts");
  const worker = readFileSync("src/lib/generation/worker.ts", "utf8");
  ok(/intent: REGULAR_COMBO_INTENT, comboCategories: \[\], comboPass: true,\s*cacheOnlyEvidence: cacheOnly/.test(worker), "the existing REGULAR_COMBO job, Combo Bets only, cache-only unless budget allows");
  const gen = readFileSync("src/lib/ai/generate.ts", "utf8");
  ok(/cacheOnly: input\.intent === EARLY_FREE_GENERATION_INTENT \|\| input\.cacheOnlyEvidence === true/.test(gen) && /cacheOnly\) : null;/.test(gen), "cache-only covers evidence and odds");
  const route = readFileSync("src/app/api/admin/generate/run/route.ts", "utf8");
  ok(/if \(banker\.claimed === 0 && !\/already in progress\/\.test\(banker\.reason \?\? ""\)\) \{\s*const combo = await runComboPass/.test(route), "runs when the Banker pass had nothing to do or stood down for budget (cached data needs no API call), never beside another run");
}
console.log(`PASS: combo pass — ${n} assertions`);
