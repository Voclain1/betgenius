/**
 * READ-ONLY before/after for the writing standard (1 Dec 2026).
 *
 * Takes up to N recently published FREE picks for upcoming matches (their
 * text is already public on the site), rebuilds each fixture's evidence from
 * the caches only (no api-football call: stops if one would be made), and
 * asks the production model for the same pick under the new editorial
 * standard. Prints the stored text beside the new text. Writes nothing:
 * the database session is read-only and the new text is never saved.
 * Paid picks are never selected or printed (the repository and its CI logs
 * are public).
 *
 *   REQUIRE_READ_ONLY=1 ANTHROPIC_API_KEY=... npx tsx scripts/preview-writing-standard.ts [n]
 */
export {};

const react = require("react");
if (typeof react.cache !== "function") react.cache = (fn: unknown) => fn;

import { prisma } from "../src/lib/prisma";
import { isPaidOnlyProvenance } from "../src/lib/paidOnly";
import { buildGenerationDigest } from "../src/lib/ai/generationContext";
import { buildPredictionRequest, checkPredictionOutput, completeWithFallback, parsePredictionOutput } from "../src/lib/ai/analysis";
import { makeAnthropicProvider } from "../src/lib/ai/providers/anthropic";

const MAX_CALLS = 4;
const take = Math.min(MAX_CALLS, Number(process.argv[2] ?? MAX_CALLS));
const words = (t: string | null | undefined) => (t ?? "").split(/\s+/).filter(Boolean).length;
const out = (section: string, data: unknown) => console.log(JSON.stringify({ section, ...(data as object) }, null, 1));

async function main() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await prisma.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: session is not read-only");
  }
  const provider = makeAnthropicProvider();
  if (!provider.isConfigured()) throw new Error("no Anthropic credential: nothing to compare");
  const now = new Date();
  // PREVIEW_MATCHES="Home v Away; ..." re-runs the same fixtures for a like-for-like comparison.
  const only = (process.env.PREVIEW_MATCHES ?? "").split(";").map((m) => m.trim().toLowerCase()).filter(Boolean);
  const rows = await prisma.prediction.findMany({
    where: {
      status: "PUBLISHED", ...(only.length ? { kickoff: { gte: new Date(+now - 86_400_000) } } : { kickoff: { gte: now } }), publishedAt: { gte: new Date(+now - 3 * 86_400_000) },
      marketType: { in: ["DOUBLE_CHANCE", "MATCH_WINNER", "DRAW_NO_BET", "OVER_UNDER", "BTTS"] },
      homeTeamApiId: { not: null }, awayTeamApiId: { not: null },
    },
    select: { id: true, provenance: true, leagueName: true, leagueApiId: true, homeTeam: true, awayTeam: true, homeTeamApiId: true, awayTeamApiId: true,
      kickoff: true, market: true, pick: true, marketType: true, selection: true, confidence: true, matchPreview: true, reasoning: true,
      categories: { select: { category: true } } },
    orderBy: { publishedAt: "desc" },
    take: 60,
  });
  // Free only, one per fixture, a spread of markets.
  const free = rows.filter((r) => !isPaidOnlyProvenance(r.provenance) && !r.categories.some((c) => c.category === "VIP" || c.category === "PREMIUM"))
    .filter((r) => !only.length || only.includes(`${r.homeTeam} v ${r.awayTeam}`.toLowerCase()));
  const picked: typeof free = [];
  const seenFixture = new Set<string>(), seenMarket = new Set<string>();
  for (const pass of [0, 1]) for (const r of free) {
    if (picked.length >= take) break;
    const fx = `${r.homeTeamApiId}-${r.awayTeamApiId}`;
    if (seenFixture.has(fx) || (pass === 0 && !only.length && seenMarket.has(r.marketType))) continue;
    seenFixture.add(fx); seenMarket.add(r.marketType); picked.push(r);
  }
  out("plan", { candidates: free.length, comparing: picked.length, maxModelCalls: MAX_CALLS });

  const totals = { before: { preview: 0, reasoning: 0 }, after: { preview: 0, reasoning: 0 }, n: 0 };
  for (const r of picked) {
    const { digest, sources } = await buildGenerationDigest({ home: r.homeTeam ?? "", away: r.awayTeam ?? "", league: r.leagueName ?? "", kickoff: r.kickoff!.toISOString(),
      homeApiId: r.homeTeamApiId, awayApiId: r.awayTeamApiId, leagueApiId: r.leagueApiId, cacheOnly: true });
    if (sources.apiCalls !== 0) throw new Error(`cache-only context reported ${sources.apiCalls} api-football calls; stopping`);
    const request = buildPredictionRequest({
      digest, tiers: ["FEATURED"],
      directive: { instruction: null, market: { label: `${r.market}: ${r.pick}`, marketType: r.marketType, selection: r.selection } },
    });
    try {
      const raw = await completeWithFallback(request, parsePredictionOutput, [provider]);
      const result = checkPredictionOutput(digest, request.label ?? "", raw);
      const p = (result.output.predictions ?? [])[0];
      totals.n++;
      totals.before.preview += words(r.matchPreview); totals.before.reasoning += words(r.reasoning);
      totals.after.preview += words(result.output.matchPreview); totals.after.reasoning += words(p?.reasoning);
      out("comparison", {
        match: `${r.homeTeam} v ${r.awayTeam}`, league: r.leagueName, pick: `${r.market}: ${r.pick}`,
        before: { confidence: r.confidence, previewWords: words(r.matchPreview), reasoningWords: words(r.reasoning), matchPreview: r.matchPreview, reasoning: r.reasoning },
        after: { confidence: p?.confidence ?? null, previewWords: words(result.output.matchPreview), reasoningWords: words(p?.reasoning), matchPreview: result.output.matchPreview, reasoning: p?.reasoning ?? null },
      });
    } catch (e: any) {
      out("error", { match: `${r.homeTeam} v ${r.awayTeam}`, error: String(e?.message ?? e).slice(0, 300) });
    }
  }
  const avg = (x: number) => Math.round(x / Math.max(1, totals.n));
  out("summary", { compared: totals.n, avgPreviewWords: { before: avg(totals.before.preview), after: avg(totals.after.preview) }, avgReasoningWords: { before: avg(totals.before.reasoning), after: avg(totals.after.reasoning) } });
}
main().catch((e) => { console.error(String(e?.message ?? e).slice(0, 500)); process.exit(1); }).finally(() => prisma.$disconnect());
