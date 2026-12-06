/**
 * Disposable-Postgres integration test for the Banker pass's database side
 * (src/lib/bankerPass.ts): target selection on real rows (early-lane detection
 * by job intent, cached market pre-filter, regular-assessment exclusion) and
 * settleBankerDraft through the real review transitions (publish, hold at the
 * floor, archive below it, Banker's daily size), then Banker curation keeping
 * the published pick. No provider or model call.
 *
 *   BETGENIUS_DISPOSABLE_PG=yes DATABASE_URL=postgresql://…@127.0.0.1:5432/… npx tsx scripts/check-banker-pass-postgres.ts
 */
import assert from "node:assert/strict";

const dbUrl = process.env.DATABASE_URL ?? "";
if (process.env.BETGENIUS_DISPOSABLE_PG !== "yes" || !/^(postgresql|postgres):\/\/[^/]+@(?:127\.0\.0\.1|localhost):5432\//.test(dbUrl)) {
  throw new Error("Refusing to write outside an explicitly marked disposable local Postgres");
}
process.env.API_FOOTBALL_KEY = "";
globalThis.fetch = (async (input: string | URL | Request) => { throw new Error("unexpected network call in test: " + String(input)); }) as typeof fetch;

async function main() {
  const { prisma } = await import("../src/lib/prisma");
  const { matchKey } = await import("../src/lib/slug");
  const { selectBankerTargets, settleBankerDraft, BANKER_PASS_INTENT, BANKER_DAY_MAX } = await import("../src/lib/bankerPass");
  const { curateBankerTips } = await import("../src/lib/geniusCuration");

  let n = 0;
  const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
  const now = new Date(), H = 3_600_000;
  const made = { users: [] as string[], jobs: [] as string[], preds: [] as string[], keys: [] as string[], ledger: [] as string[] };
  const admin = await prisma.user.create({ data: { email: `bp-${+now}@example.invalid`, role: "ADMIN" } });
  made.users.push(admin.id);
  // Far enough ahead for the window, same Lagos day for every fixture here.
  const kickoff = new Date(+now + 20 * H);
  const s = (value: string, median: number) => ({ value, median, best: median + 0.05, bookmakers: 9, bestBookmaker: "X" });
  const odds = (home: number) => ({ bookmakerCount: 9, update: new Date(+now - 20 * 60_000).toISOString(), markets: [
    { market: "Match Winner", selections: [s("Home", 1 / (home * 1.04)), s("Draw", 1 / (((1 - home) * 0.6) * 1.04)), s("Away", 1 / (((1 - home) * 0.4) * 1.04))] },
  ] });
  let seq = 0;
  const fixture = async (o: { home: number; lane: "early" | "regular"; marketHome: number | null; earlyPublished?: boolean }) => {
    const i = ++seq, homeId = 970000 + i * 2, fixtureApiId = 980000 + i;
    const key = matchKey({ homeTeamApiId: homeId, awayTeamApiId: homeId + 1, kickoff })!;
    await prisma.generationAttempt.create({ data: { matchKey: key, fixtureApiId, leagueApiId: 88, leagueName: "Eredivisie", homeTeam: `BP${i}H`, awayTeam: `BP${i}A`, kickoff, status: "SUCCEEDED", predictionIds: [] } });
    made.ledger.push(key);
    const job = await prisma.aIJob.create({ data: { userId: admin.id, model: "test", rawOutput: "{}", contextComplete: false,
      prompt: JSON.stringify({ intent: o.lane === "early" ? "EARLY_FREE" : undefined, fixtureApiId }) } });
    made.jobs.push(job.id);
    const p = await prisma.prediction.create({ data: { authorId: admin.id, category: "FEATURED", status: o.earlyPublished ? "PUBLISHED" : "PENDING_REVIEW", homeTeam: `BP${i}H`, awayTeam: `BP${i}A`,
      homeTeamApiId: homeId, awayTeamApiId: homeId + 1, kickoff, leagueApiId: 88, leagueName: "Eredivisie", fixtureApiId,
      marketType: "DOUBLE_CHANCE", selection: { value: "HOME_OR_DRAW" }, manualSettlementOnly: false, market: "Double Chance", pick: "Home or Draw",
      odds: 1.2, confidence: 66, reasoning: "Early analysis from cached evidence.", matchPreview: "Preview.", contextComplete: false, aiJobId: job.id,
      provenance: "STANDARD_CURATED", publishedAt: o.earlyPublished ? new Date(+now - H) : null, categories: { create: [{ category: "FEATURED", manual: false }] } } });
    made.preds.push(p.id);
    if (o.marketHome != null) {
      await prisma.fixtureOddsCache.create({ data: { matchKey: key, fixtureApiId, fetchedAt: new Date(+now - 10 * 60_000), bookmakerCount: 9, oddsJson: odds(o.marketHome) } as never });
      made.keys.push(key);
    }
    return { i, key, fixtureApiId, homeId };
  };
  const bankerDraft = async (f: { i: number; fixtureApiId: number; homeId: number }, confidence: number, o: { intent?: string; contextComplete?: boolean } = {}) => {
    const job = await prisma.aIJob.create({ data: { userId: admin.id, model: "test", rawOutput: "{}", contextComplete: true,
      prompt: JSON.stringify({ intent: o.intent ?? BANKER_PASS_INTENT, fixtureApiId: f.fixtureApiId, kickoff: kickoff.toISOString() }) } });
    made.jobs.push(job.id);
    const p = await prisma.prediction.create({ data: { authorId: admin.id, category: "BANKER", status: "PENDING_REVIEW", homeTeam: `BP${f.i}H`, awayTeam: `BP${f.i}A`,
      homeTeamApiId: f.homeId, awayTeamApiId: f.homeId + 1, kickoff, leagueApiId: 88, leagueName: "Eredivisie", fixtureApiId: f.fixtureApiId,
      marketType: "MATCH_WINNER", selection: { value: "HOME" }, manualSettlementOnly: false, market: "Match Winner", pick: "Home",
      odds: 1.3, confidence, reasoning: "Fresh evidence assessment for Banker.", matchPreview: "Preview.", contextComplete: o.contextComplete ?? true, aiJobId: job.id,
      provenance: "BANKER_GENERATED", categories: { create: [{ category: "BANKER", manual: false }] } } });
    made.preds.push(p.id);
    return p;
  };

  try {
    // ── target selection on real rows ──────────────────────────────────────
    const strong = await fixture({ home: 1, lane: "early", marketHome: 0.82 });
    const weak = await fixture({ home: 2, lane: "early", marketHome: 0.5 });
    const unpriced = await fixture({ home: 3, lane: "early", marketHome: null });
    const regular = await fixture({ home: 4, lane: "regular", marketHome: 0.85 });
    const covered = await fixture({ home: 5, lane: "early", marketHome: 0.86, earlyPublished: true });
    const plan = await selectBankerTargets(now, 4);
    const ids = plan.targets.map((t) => t.fixtureApiId);
    ok(ids.includes(strong.fixtureApiId), "early-only fixture with a strong cached market is a target (lane read from the job intent)");
    ok(!ids.includes(weak.fixtureApiId) && !ids.includes(unpriced.fixtureApiId), "balanced or unpriced markets are not worth a model call");
    ok(!ids.includes(regular.fixtureApiId), "a regular-assessed fixture is left to normal curation");
    ok(!ids.includes(covered.fixtureApiId) && (plan.skipped.MATCH_COVERED ?? 0) >= 1, "the early pick already on the site: no model call for a second assessment");

    // ── settling drafts through the real review transitions ────────────────
    const pub = await bankerDraft(strong, 79);
    const r1 = await settleBankerDraft(pub.id, admin.id);
    const pubRow = await prisma.prediction.findUniqueOrThrow({ where: { id: pub.id }, include: { categories: true } });
    ok(r1.outcome === "published" && pubRow.status === "PUBLISHED", `a fresh 79 at a verified price is published (${r1.blocks.join(",")})`);
    ok(pubRow.categories.map((c) => c.category).join() === "BANKER", "...to Banker only");
    const earlyRow = await prisma.prediction.findFirstOrThrow({ where: { fixtureApiId: strong.fixtureApiId, provenance: "STANDARD_CURATED" } });
    ok(earlyRow.status === "PENDING_REVIEW" && earlyRow.confidence === 66, "the early pick is untouched");
    ok((await selectBankerTargets(now, 4)).targets.every((t) => t.fixtureApiId !== strong.fixtureApiId), "a fixture with a Banker pick is not targeted again");

    const low = await bankerDraft(weak, 72);
    const r2 = await settleBankerDraft(low.id, admin.id);
    ok(r2.outcome === "archived" && (await prisma.prediction.findUniqueOrThrow({ where: { id: low.id } })).status === "ARCHIVED", "below 75: archived, never public");
    const thin = await bankerDraft(unpriced, 80, { contextComplete: false });
    const r3 = await settleBankerDraft(thin.id, admin.id);
    ok(r3.outcome === "held" && r3.blocks.includes("NO_MATCH_CONTEXT") && r3.blocks.includes("NO_VERIFIED_PRICE"), "at the floor but unverifiable: held for an admin");
    const foreign = await bankerDraft(regular, 85, { intent: "SOMETHING_ELSE" });
    ok((await settleBankerDraft(foreign.id, admin.id)).outcome === "held", "a row from another job is never published or archived by this pass");

    // ── Banker's daily size ────────────────────────────────────────────────
    const extra = [];
    for (let k = 0; k < BANKER_DAY_MAX; k++) {
      const f = await fixture({ home: 10 + k, lane: "early", marketHome: 0.84 });
      extra.push(await bankerDraft(f, 80));
    }
    const outcomes = [];
    for (const d of extra) outcomes.push((await settleBankerDraft(d.id, admin.id)).outcome);
    const publishedToday = await prisma.prediction.count({ where: { id: { in: made.preds }, status: "PUBLISHED", categories: { some: { category: "BANKER" } } } });
    ok(publishedToday === BANKER_DAY_MAX && outcomes.filter((o) => o === "held").length === 1, `never past Banker's daily size (${publishedToday} published)`);

    // ── curation keeps the pass's picks ────────────────────────────────────
    await curateBankerTips(now);
    ok((await prisma.predictionCategoryLink.count({ where: { predictionId: pub.id, category: "BANKER" } })) === 1, "Banker curation keeps the pass's pick (generated as a banker)");
  } finally {
    await prisma.predictionRevision.deleteMany({ where: { predictionId: { in: made.preds } } });
    await prisma.notificationEvent.deleteMany({ where: { predictionId: { in: made.preds } } }).catch(() => {});
    await prisma.predictionCategoryLink.deleteMany({ where: { predictionId: { in: made.preds } } });
    await prisma.prediction.deleteMany({ where: { id: { in: made.preds } } });
    await prisma.aIJob.deleteMany({ where: { id: { in: made.jobs } } });
    await prisma.fixtureOddsCache.deleteMany({ where: { matchKey: { in: made.keys } } });
    await prisma.generationAttempt.deleteMany({ where: { matchKey: { in: made.ledger } } });
    await prisma.user.deleteMany({ where: { id: { in: made.users } } });
    await prisma.$disconnect();
  }
  console.log(`PASS: Banker pass on Postgres — ${n} assertions`);
}
main().catch((e) => { console.error(e); process.exit(1); });
