/**
 * Two free picks per match, and the full-match page, against a disposable
 * PostgreSQL: the real publish transaction refuses a third free pick; a pick
 * waiting on a full match leaves the review queue for its own page; Replace
 * swaps atomically (or changes nothing); Dismiss archives. Paid-only picks do not
 * take a slot (combo exemption: scripts/check-free-single-cap.ts). Refuses to run anywhere but the local CI database.
 */
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { applyReviewAction } from "../src/lib/predictions";
import { DuplicateReviewRequired, duplicatePublishGuard } from "../src/lib/duplicatePublication";
import { FreeSingleCapError } from "../src/lib/freeSingleCap";
import { dismissWaiting, FullMatchError, FULL_MATCH_REPLACEMENT_JOB, loadFullMatchQueue, replacePublished, waitingOnFullMatches } from "../src/lib/fullMatches";
import { loadReviewQueue } from "../src/lib/reviewQueue";

async function main() {
  if (process.env.BETGENIUS_DISPOSABLE_PG !== "yes" || !process.env.DATABASE_URL?.includes("127.0.0.1:5432/betgenius_paid_ci"))
    throw new Error("Refusing full-match integration test outside disposable local CI PostgreSQL");
  const user = await prisma.user.create({ data: { email: "full-ci-" + Date.now() + "@example.invalid", role: "ADMIN" } });
  const kickoff = new Date(Date.now() + 3 * 86_400_000);
  const fixtureApiId = 770_000 + Math.floor(Math.random() * 10_000);
  const make = (over: Record<string, unknown>, categories = ["FEATURED"]) => prisma.prediction.create({
    data: { category: categories[0], market: "Match Winner", marketType: "MATCH_WINNER", selection: { value: "HOME" } as any, pick: "Home", confidence: 72, odds: 1.9,
      reasoning: "Disposable integration fixture", authorId: user.id, homeTeam: "CI Home", awayTeam: "CI Away", homeTeamApiId: fixtureApiId * 2, awayTeamApiId: fixtureApiId * 2 + 1,
      fixtureApiId, kickoff, leagueApiId: 39, leagueName: "Premier League", status: "PENDING_REVIEW", contextComplete: true,
      categories: { create: categories.map((category) => ({ category })) }, ...over } as any,
    include: { categories: true },
  });
  const publish = (row: any) => applyReviewAction(row, "PUBLISH", user.id, duplicatePublishGuard({ actorId: user.id, predictionId: row.id, decision: { reason: "integration: distinct market" } }));
  const status = async (id: string) => (await prisma.prediction.findUniqueOrThrow({ where: { id } })).status;

  try {
    // Two free picks publish; a third is refused inside the transaction and stays waiting.
    const home = await make({});
    const btts = await make({ market: "Both Teams To Score", marketType: "BTTS", selection: { value: "YES" }, pick: "Yes" });
    await publish(home); await publish(btts);
    const goals = await make({ market: "Total Goals", marketType: "OVER_UNDER", selection: { line: 2.5, direction: "OVER" }, pick: "Over 2.5 Goals" }, ["GOALS"]);
    await assert.rejects(() => publish(goals), (e) => e instanceof FreeSingleCapError);
    assert.equal(await status(goals.id), "PENDING_REVIEW", "the refused pick is held, never archived");

    // A paid tier's own pick on the full match still publishes: paid tiers choose their games.
    const vip = await make({ provenance: "VIP_GENERATED", market: "Draw No Bet", marketType: "DRAW_NO_BET", pick: "Home (draw no bet)" }, ["VIP"]);
    await applyReviewAction(vip, "PUBLISH", user.id);
    assert.equal(await status(vip.id), "PUBLISHED", "a paid-only pick is not capped");

    // The waiting pick leaves the review queue for the full-match page, beside both published picks.
    const full = await waitingOnFullMatches([goals]);
    assert.equal(full.get(goals.id)?.length, 2);
    const queue = await loadReviewQueue();
    assert.ok(![...queue.ready, ...queue.attention].some((i) => i.id === goals.id), "not in the review queue");
    assert.ok(queue.waitingOnFullMatches >= 1);
    const group = (await loadFullMatchQueue()).find((g) => g.waiting.some((w) => w.id === goals.id));
    assert.ok(group, "on the full-match page");
    assert.deepEqual(group!.published.map((p) => p.id).sort(), [home.id, btts.id].sort(), "with the two published picks shown");

    // Replace: one transaction archives the chosen published pick and publishes the waiting one.
    await replacePublished(goals.id, btts.id, user.id);
    assert.equal(await status(goals.id), "PUBLISHED");
    assert.equal(await status(btts.id), "ARCHIVED");
    assert.equal(await status(home.id), "PUBLISHED", "the other pick is untouched");
    assert.equal(await prisma.jobRun.count({ where: { job: FULL_MATCH_REPLACEMENT_JOB, detail: { path: ["published"], equals: goals.id } } }), 1, "audited");

    // A replacement that contradicts the pick left beside it changes nothing.
    const away = await make({ pick: "Away", selection: { value: "AWAY" } });
    await assert.rejects(() => replacePublished(away.id, goals.id, user.id), (e) => e instanceof DuplicateReviewRequired);
    assert.equal(await status(goals.id), "PUBLISHED", "rolled back: nothing archived");
    assert.equal(await status(away.id), "PENDING_REVIEW");

    // Replacing a pick from another match is refused before any write.
    const other = await make({ fixtureApiId: fixtureApiId + 1, homeTeamApiId: fixtureApiId * 2 + 7, awayTeamApiId: fixtureApiId * 2 + 9 });
    await publish(other);
    await assert.rejects(() => replacePublished(away.id, other.id, user.id), (e) => e instanceof FullMatchError);
    assert.equal(await status(other.id), "PUBLISHED");

    // Dismiss: gone.
    await dismissWaiting(away.id, user.id);
    assert.equal(await status(away.id), "ARCHIVED");
    assert.ok(!(await loadFullMatchQueue()).some((g) => g.waiting.some((w) => w.id === away.id)), "a dismissed pick leaves the page");

    console.log("PASS: full matches (two-pick cap, own page, atomic replace, dismiss) against PostgreSQL");
  } finally {
    await prisma.prediction.deleteMany({ where: { authorId: user.id } });
    await prisma.jobRun.deleteMany({ where: { job: { in: [FULL_MATCH_REPLACEMENT_JOB, "duplicate-publication-override"] } } });
    await prisma.user.delete({ where: { id: user.id } }).catch(() => undefined);
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
