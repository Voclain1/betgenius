/**
 * The Banker pass (src/lib/bankerPass.ts): which early-covered fixtures the
 * regular engine re-assesses, and what it may publish. Pure, no database.
 *
 *   npx tsx scripts/check-banker-pass.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  planBankerTargets, bankerAutoPublishVerdict, bankerPassMode, inBankerWindow, readBankerAttempt,
  BANKER_PASS_INTENT, BANKER_PASS_PER_KICKOFF_DAY, BANKER_PASS_DAILY_SPEND, BANKER_PASS_MIN_MARKET, BANKER_DAY_MAX,
  type BankerFixtureRow, type BankerLedgerRow,
} from "../src/lib/bankerPass";

let n = 0;
const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
const eq = (a: unknown, b: unknown, m: string) => { assert.deepEqual(a, b, m); n++; };
const NOW = new Date("2026-11-30T09:00:00Z");
const H = 3_600_000;
const at = (h: number) => new Date(NOW.getTime() + h * H);
const day = (d: Date) => d.toISOString().slice(0, 10);

const fx = (i: number, o: { kickoffIn?: number; league?: number } = {}) => {
  const kickoff = at(o.kickoffIn ?? 20);
  const key = `${1000 + i}-${2000 + i}-${day(kickoff)}`;
  const ledger: BankerLedgerRow = { matchKey: key, fixtureApiId: 9000 + i, leagueApiId: o.league ?? 88, leagueName: "Eredivisie", homeTeam: `H${i}`, awayTeam: `A${i}`, kickoff, round: null, status: "SUCCEEDED" };
  const row = (p: Partial<BankerFixtureRow> = {}): BankerFixtureRow => ({ fixtureApiId: 9000 + i, homeTeamApiId: 1000 + i, awayTeamApiId: 2000 + i, kickoff, status: "PENDING_REVIEW",
    provenance: "STANDARD_CURATED", marketType: "DOUBLE_CHANCE", categories: ["FEATURED"], earlyLane: true, ...p });
  return { ledger, row };
};
const plan = (fixtures: Array<{ ledger: BankerLedgerRow; rows: BankerFixtureRow[]; signal?: number | null }>, extra: { attempts?: Array<{ fixtureApiId: number | null; kickoff: Date | null; createdAt: Date }>; limit?: number } = {}) =>
  planBankerTargets({
    ledger: fixtures.map((f) => f.ledger), rows: fixtures.flatMap((f) => f.rows),
    attempts: extra.attempts ?? [], now: NOW, limit: extra.limit ?? 1,
    marketSignal: new Map(fixtures.map((f) => [f.ledger.fixtureApiId!, f.signal === undefined ? 80 : f.signal])),
  });

// ── targeting ───────────────────────────────────────────────────────────────
{
  const a = fx(1);
  eq(plan([{ ledger: a.ledger, rows: [a.row()] }]).targets.map((t) => t.fixtureApiId), [9001], "an early-only fixture in the window is a target");
  eq(plan([{ ledger: a.ledger, rows: [a.row({ status: "DRAFT" })] }]).targets.length, 1, "an unpublished early draft also counts as early coverage");
  eq(plan([{ ledger: a.ledger, rows: [a.row(), a.row({ earlyLane: false })] }]).skipped, { HAS_REGULAR_ASSESSMENT: 1 }, "a fixture with a regular (fresh-evidence) row is left to normal curation");
  eq(plan([{ ledger: a.ledger, rows: [a.row(), a.row({ earlyLane: false, provenance: "BANKER_GENERATED", categories: ["BANKER"] })] }]).skipped, { HAS_BANKER_PICK: 1 }, "one Banker pick per fixture");
  eq(plan([{ ledger: a.ledger, rows: [a.row({ categories: ["FEATURED", "BANKER"] })] }]).skipped, { HAS_BANKER_PICK: 1 }, "an early pick already in Banker is enough");
  eq(plan([{ ledger: a.ledger, rows: [a.row(), a.row({ earlyLane: false, provenance: "GOALS_GENERATED", categories: ["GOALS"], status: "PENDING_REVIEW" })] }]).targets.length, 1, "a Goals row is not a regular assessment");
  eq(plan([{ ledger: a.ledger, rows: [a.row(), a.row({ status: "PUBLISHED" }), a.row({ earlyLane: false, provenance: "GOALS_GENERATED", categories: ["GOALS"], status: "PUBLISHED" })] }]).skipped, { MATCH_FULL: 1 }, "two free picks already published (early + Goals): no third from the Banker pass");
  eq(plan([{ ledger: a.ledger, rows: [a.row({ status: "PUBLISHED" })] }]).skipped, { MATCH_COVERED: 1 }, "the early pick is already on the site: no model call for a second assessment");
  eq(plan([{ ledger: a.ledger, rows: [a.row({ status: "PUBLISHED", categories: ["SAME_GAME_DOUBLE"], marketType: "SAME_GAME_DOUBLE" }), a.row()] }]).targets.length, 1, "...a published combo does not cover the match");
  eq(plan([{ ledger: a.ledger, rows: [a.row(), a.row({ earlyLane: false, provenance: "VIP_GENERATED", categories: ["VIP"] })] }]).targets.length, 1, "a paid-only row is invisible here");
  eq(plan([{ ledger: a.ledger, rows: [] }]).skipped, { NOT_YET_GENERATED: 1 }, "uncovered fixtures belong to ordinary generation, not this pass");
  eq(plan([{ ledger: a.ledger, rows: [a.row()], signal: null }]).skipped, { NO_MARKET_SIGNAL: 1 }, "no cached market: not worth a model call");
  eq(plan([{ ledger: a.ledger, rows: [a.row()], signal: BANKER_PASS_MIN_MARKET - 0.1 }]).skipped, { MARKET_BELOW_SIGNAL: 1 }, "a balanced market: a 75+ pick is implausible");
  eq(plan([{ ledger: a.ledger, rows: [a.row()] }], { attempts: [{ fixtureApiId: 9001, kickoff: a.ledger.kickoff, createdAt: NOW }] }).skipped, { ALREADY_ATTEMPTED: 1 }, "one attempt per fixture");
  const far = fx(2, { kickoffIn: 60 }), near = fx(3, { kickoffIn: 1 });
  eq(plan([{ ledger: far.ledger, rows: [far.row()] }, { ledger: near.ledger, rows: [near.row()] }]).skipped, { OUTSIDE_WINDOW: 2 }, "regular window only (2-48h)");
  ok(inBankerWindow(at(3), new Date("2026-11-30T09:00:00Z")) && !inBankerWindow(at(49), NOW), "window bounds");
}
// ── ordering and caps ───────────────────────────────────────────────────────
{
  const weak = fx(4), strong = fx(5);
  eq(plan([{ ledger: weak.ledger, rows: [weak.row()], signal: 72 }, { ledger: strong.ledger, rows: [strong.row()], signal: 88 }]).targets[0].fixtureApiId, 9005, "strongest market first");
  const many = Array.from({ length: 4 }, (_, i) => fx(10 + i));
  const kd = many[0].ledger.kickoff;
  const full = Array.from({ length: BANKER_PASS_PER_KICKOFF_DAY }, (_, i) => ({ fixtureApiId: 500 + i, kickoff: kd, createdAt: new Date(NOW.getTime() - 30 * H) }));
  eq(plan(many.map((f) => ({ ledger: f.ledger, rows: [f.row()] })), { attempts: full, limit: 4 }).targets.length, 0, "per-kickoff-day attempt cap");
  const spent = Array.from({ length: BANKER_PASS_DAILY_SPEND }, (_, i) => ({ fixtureApiId: 700 + i, kickoff: null, createdAt: NOW }));
  ok(plan(many.map((f) => ({ ledger: f.ledger, rows: [f.row()] })), { attempts: spent }).stoodDown?.includes("spend"), "per-day spend cap");
  eq(plan(many.map((f) => ({ ledger: f.ledger, rows: [f.row()] })), { limit: 1 }).targets.length, 1, "one fixture per run");
}
// ── publish gate ────────────────────────────────────────────────────────────
{
  const good = { provenance: "BANKER_GENERATED", intent: BANKER_PASS_INTENT as string, status: "PENDING_REVIEW", rewriteCount: 0, marketType: "MATCH_WINNER", categories: ["BANKER"], confidence: 78, contextComplete: true, kickoff: at(20) };
  const fix = { otherBankerRows: 0, priceFailure: null, publishedBankerOnDay: 3 };
  eq(bankerAutoPublishVerdict(good, fix, NOW), { publish: true, blocks: [] }, "a fresh 75+ Banker-only draft at a verified price publishes");
  const b = (o: Partial<typeof good>, f: Partial<typeof fix> = {}) => bankerAutoPublishVerdict({ ...good, ...o }, { ...fix, ...f }, NOW).blocks;
  eq(b({ confidence: 74 }), ["BELOW_FLOOR"], "below 75 never publishes");
  eq(b({ contextComplete: false }), ["NO_MATCH_CONTEXT"], "fresh evidence must be complete");
  eq(b({}, { priceFailure: "BELOW_MINIMUM_ODDS" as never }), ["PRICE_CHECK_FAILED"], "the automatic price floor applies");
  eq(b({}, { verifiedPrice: false } as never), ["NO_VERIFIED_PRICE"], "automatic publication needs a real price, not just no failure");
  eq(b({ categories: ["FEATURED", "BANKER"] }), ["NOT_BANKER_ONLY"], "never FEATURED: the homepage and the early pick are untouched");
  eq(b({ intent: "EARLY_FREE" }), ["NOT_BANKER_PASS"], "only this pass's own drafts");
  eq(b({ rewriteCount: 1 }), ["REWRITTEN"], "a human-requested rewrite is published by a human");
  eq(b({ kickoff: at(0.5) }), ["TOO_CLOSE_TO_KICKOFF"], "not within an hour of kickoff");
  eq(b({}, { otherBankerRows: 1 }), ["ANOTHER_BANKER_ON_FIXTURE"], "one Banker per fixture");
  eq(b({}, { publishedBankerOnDay: BANKER_DAY_MAX }), ["BANKER_DAY_FULL"], "never past Banker's daily size");
}
// ── flags, attempt records, wiring ─────────────────────────────────────────
{
  ok(bankerPassMode({}) === "on" && bankerPassMode({ BANKER_PASS_MODE: " OFF " }) === "off", "on by default, BANKER_PASS_MODE=off disables");
  eq(readBankerAttempt(JSON.stringify({ intent: BANKER_PASS_INTENT, fixtureApiId: 7, kickoff: "2026-12-01T15:00:00Z" }), NOW)?.fixtureApiId, 7, "attempts are read from the job prompt");
  eq(readBankerAttempt(JSON.stringify({ intent: "GOALS", fixtureApiId: 7 }), NOW), null, "other passes' jobs are not attempts");
  const route = readFileSync("src/app/api/admin/generate/run/route.ts", "utf8");
  ok(/if \(wantsRegularCombo && !matchKeys && !leagueApiIds\?\.length && \(report\.ok \|\| budgetStandDown\) && report\.claimed === 0\) \{\s*const banker = await runBankerPass/.test(route), "runs when a scheduled ordinary run claimed nothing, including a budget stand-down");
  ok(/const budgetStandDown = !report\.ok && \/budget nearly exhausted\/\.test\(report\.reason \?\? ""\);/.test(route), "...but not when another run holds the lease");
  const worker = readFileSync("src/lib/generation/worker.ts", "utf8");
  ok(/categories: \["BANKER"\], intent: BANKER_PASS_INTENT/.test(worker), "generated on the Banker route, persisted to BANKER only");
}
console.log(`PASS: Banker pass — ${n} assertions`);
