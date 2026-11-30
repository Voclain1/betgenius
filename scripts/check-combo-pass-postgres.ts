/**
 * Disposable-Postgres end-to-end test of the combo pass (runComboPass), with a
 * stubbed model provider and evidence present ONLY in the caches:
 *  - an early-covered fixture gets a same-game combo built by the existing
 *    REGULAR_COMBO job: hidden legs plus one assembled double, Combo Bets only;
 *  - with the day's API budget short, it runs from cached data and makes no
 *    football-API request (any such request fails this test);
 *  - the early pick is untouched; a second run does not repeat the fixture.
 *
 *   BETGENIUS_DISPOSABLE_PG=yes DATABASE_URL=postgresql://…@127.0.0.1:5432/… npx tsx scripts/check-combo-pass-postgres.ts
 */
import assert from "node:assert/strict";

const dbUrl = process.env.DATABASE_URL ?? "";
if (process.env.BETGENIUS_DISPOSABLE_PG !== "yes" || !/^(postgresql|postgres):\/\/[^/]+@(?:127\.0\.0\.1|localhost):5432\//.test(dbUrl)) {
  throw new Error("Refusing to write outside an explicitly marked disposable local Postgres");
}
process.env.ANTHROPIC_API_KEY = "";
process.env.GEMINI_API_KEY = "";
process.env.GROQ_API_KEY = "dummy-test-key-not-real";
process.env.API_FOOTBALL_KEY = "dummy-football-key-not-real";
process.env.PAID_ROUTE_PRIMARY_PROVIDER = "";

let nextOutput: unknown = null;
let modelCalls = 0, footballCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.groq.com/")) {
    modelCalls++;
    void init;
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(nextOutput) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }),
      { status: 200, headers: { "content-type": "application/json" } });
  }
  footballCalls++;
  throw new Error("unexpected network call in test: " + url);
}) as typeof fetch;

async function main() {
  const { prisma } = await import("../src/lib/prisma");
  const { matchKey } = await import("../src/lib/slug");
  const { utcDay } = await import("../src/lib/football/usage");
  const { runComboPass } = await import("../src/lib/generation/worker");

  let n = 0;
  const ok = (c: unknown, m: string) => { assert.ok(c, m); n++; };
  const now = Date.now(), H = 3_600_000, D = 24 * H;
  const iso = (d: number) => new Date(now + d * D).toISOString();
  const made = { users: [] as string[], jobs: [] as string[], preds: [] as string[], ledger: [] as string[], teams: [] as number[] };
  const admin = await prisma.user.create({ data: { email: `cp-${now}@example.invalid`, role: "ADMIN" } });
  made.users.push(admin.id);
  const day = utcDay();
  const usageBefore = await prisma.apiUsage.findUnique({ where: { day_path: { day, path: "/combo-pass-test" } } });

  const teamDigest = (apiId: number, name: string) => ({
    apiId, name, rank: 4, points: 22, overall: { played: 12, win: 7, draw: 2, loss: 3, goalsFor: 21, goalsAgainst: 12 },
    home: null, away: null, goalsForAvg: 1.8, goalsAgainstAvg: 1.0, cleanSheets: null, failedToScore: null, form: "WWLWD",
    streak: null, biggest: null, formations: [], cards: null, penalties: null,
    last5: [{ date: iso(-6), opponent: "Gamma", opponentApiId: 1, venue: "home", result: "W", goalsFor: 2, goalsAgainst: 1 },
      { date: iso(-2), opponent: "Delta", opponentApiId: 2, venue: "away", result: "W", goalsFor: 3, goalsAgainst: 1 }],
    availability: [], availabilityAsOf: null, keyPlayers: [],
  });
  // Three early-covered fixtures on one kickoff day (a combo target of 1); only the first has cached evidence.
  const kickoff = (k: number) => new Date(now + (18 + k) * H);
  const fixtures: Array<{ fixtureApiId: number; home: number; key: string; earlyPick: string }> = [];
  try {
    await prisma.apiUsage.upsert({ where: { day_path: { day, path: "/combo-pass-test" } }, create: { day, path: "/combo-pass-test", count: 7000 }, update: { count: 7000 } });
    for (let k = 0; k < 3; k++) {
      const home = 960100 + k * 2, fixtureApiId = 960900 + k, ko = kickoff(k);
      const key = matchKey({ homeTeamApiId: home, awayTeamApiId: home + 1, kickoff: ko })!;
      await prisma.generationAttempt.create({ data: { matchKey: key, fixtureApiId, leagueApiId: 39, leagueName: "Premier League", homeTeam: `Alpha${k}`, awayTeam: `Beta${k}`, kickoff: ko, status: "SUCCEEDED", predictionIds: [] } });
      made.ledger.push(key);
      const job = await prisma.aIJob.create({ data: { userId: admin.id, model: "test", rawOutput: "{}", contextComplete: true, prompt: JSON.stringify({ intent: "EARLY_FREE", fixtureApiId }) } });
      made.jobs.push(job.id);
      const p = await prisma.prediction.create({ data: { authorId: admin.id, category: "FEATURED", status: "PUBLISHED", homeTeam: `Alpha${k}`, awayTeam: `Beta${k}`,
        homeTeamApiId: home, awayTeamApiId: home + 1, kickoff: ko, leagueApiId: 39, leagueName: "Premier League", fixtureApiId,
        marketType: "DOUBLE_CHANCE", selection: { value: "HOME_OR_DRAW" }, manualSettlementOnly: false, market: "Double Chance", pick: "Alpha or Draw",
        odds: 1.3, confidence: 68, reasoning: "Early analysis.", matchPreview: "Preview.", contextComplete: true, aiJobId: job.id, provenance: "STANDARD_CURATED",
        publishedAt: new Date(now - H), categories: { create: [{ category: "FEATURED", manual: false }] } } });
      made.preds.push(p.id);
      fixtures.push({ fixtureApiId, home, key, earlyPick: p.id });
      if (k === 0) {
        for (const [id, name] of [[home, "Alpha0"], [home + 1, "Beta0"]] as const) {
          await prisma.teamEnrichmentCache.create({ data: { teamApiId: id, teamName: name, fetchedAt: new Date(now - H), teamDigestJson: teamDigest(id, name) } as never });
          made.teams.push(id);
        }
      }
    }
    const reasoningA = "Alpha have won seven of twelve league games and arrive in good form, so the home side carries the stronger case on the season's numbers.";
    const reasoningB = "Both sides have scored freely this season, Alpha averaging close to two goals a game, which points to a match with at least three goals.";
    nextOutput = {
      matchPreview: "Alpha host Beta with the better league record this season and a stronger attack on the numbers.\n\nBeta have been solid but concede regularly away from home.",
      keyFactors: ["Alpha have the better league record", "Both attacks have been productive"],
      predictions: [
        { marketType: "MATCH_WINNER", selection: { value: "HOME" }, confidence: 72, reasoning: reasoningA },
        { marketType: "OVER_UNDER", selection: { line: 2.5, direction: "OVER" }, confidence: 70, reasoning: reasoningB },
      ],
    };
    const run = await runComboPass({ authorId: admin.id, now: new Date(now) });
    ok(run.claimed === 1 && run.comboPass.target?.fixture === "Alpha0 vs Beta0", `the early-covered fixture is targeted (${JSON.stringify(run.comboPass.skipped)} ${run.results[0]?.error ?? ""})`);
    ok(run.comboPass.cacheOnly === true, "with the budget short it runs from cached data only");
    ok(footballCalls === 0 && modelCalls >= 1, `no football-API request; the model was called (${modelCalls})`);
    const rows = await prisma.prediction.findMany({ where: { fixtureApiId: fixtures[0].fixtureApiId, id: { not: fixtures[0].earlyPick } }, include: { categories: true } });
    const double = rows.find((r) => r.marketType === "SAME_GAME_DOUBLE");
    const legs = rows.filter((r) => r.marketType !== "SAME_GAME_DOUBLE");
    made.preds.push(...rows.map((r) => r.id));
    ok(!!double && run.comboPass.combo?.pick === double.pick, `one assembled combo: ${double?.pick}`);
    ok(double!.status === "PENDING_REVIEW" && double!.categories.map((c) => c.category).join() === "SAME_GAME_DOUBLE", "Combo Bets only, in review like every regular combo");
    ok(legs.length === 2 && legs.every((l) => l.categories.map((c) => c.category).join() === "SAME_GAME_DOUBLE"), "both legs are hidden combo legs, never FEATURED");
    const early = await prisma.prediction.findUniqueOrThrow({ where: { id: fixtures[0].earlyPick }, include: { categories: true } });
    ok(early.status === "PUBLISHED" && early.categories.map((c) => c.category).join() === "FEATURED" && early.confidence === 68, "the early pick is untouched");
    const job = await prisma.aIJob.findFirstOrThrow({ where: { prompt: { contains: '"comboPass":true' }, userId: admin.id } });
    made.jobs.push(job.id);
    const again = await runComboPass({ authorId: admin.id, now: new Date(now) });
    ok(again.comboPass.stoodDown !== null || again.comboPass.target?.fixture !== "Alpha0 vs Beta0", "the fixture is not attempted again (it has a combo, and one combo fills this day's target)");
  } finally {
    globalThis.fetch = realFetch;
    const extraJobs = await prisma.aIJob.findMany({ where: { userId: { in: made.users } }, select: { id: true } });
    const all = [...new Set([...made.preds, ...(await prisma.prediction.findMany({ where: { fixtureApiId: { in: fixtures.map((f) => f.fixtureApiId) } }, select: { id: true } })).map((r) => r.id)])];
    await prisma.predictionRevision.deleteMany({ where: { predictionId: { in: all } } });
    await prisma.predictionCategoryLink.deleteMany({ where: { predictionId: { in: all } } });
    await prisma.prediction.deleteMany({ where: { id: { in: all } } });
    await prisma.aIJob.deleteMany({ where: { id: { in: [...made.jobs, ...extraJobs.map((j) => j.id)] } } });
    await prisma.generationAttempt.deleteMany({ where: { matchKey: { in: made.ledger } } });
    await prisma.teamEnrichmentCache.deleteMany({ where: { teamApiId: { in: made.teams } } });
    await prisma.appLock.deleteMany({ where: { key: { startsWith: "combo-pass-retry:" } } });
    if (usageBefore) await prisma.apiUsage.update({ where: { day_path: { day, path: "/combo-pass-test" } }, data: { count: usageBefore.count } });
    else await prisma.apiUsage.deleteMany({ where: { day, path: "/combo-pass-test" } });
    await prisma.user.deleteMany({ where: { id: { in: made.users } } });
    await prisma.$disconnect();
  }
  console.log(`PASS: combo pass on Postgres — ${n} assertions`);
}
main().catch((e) => { console.error(e); process.exit(1); });
