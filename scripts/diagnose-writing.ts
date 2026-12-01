/**
 * READ-ONLY: samples of published FREE match previews and reasoning, for an
 * editorial review. Free published text is already public on the site; paid
 * picks' text is never printed (the repository and its CI logs are public).
 * Also basic readability numbers across all free picks of the last 3 days.
 *
 *   REQUIRE_READ_ONLY=1 npx tsx scripts/diagnose-writing.ts [samples]
 */
import { PrismaClient } from "@prisma/client";
import { isPaidOnlyProvenance } from "../src/lib/paidOnly";

const db = new PrismaClient();
const take = Number(process.argv[2] ?? 8);
const out = (section: string, data: unknown) => console.log(JSON.stringify({ section, ...(data as object) }));
const words = (t: string) => t.split(/\s+/).filter(Boolean);
const sentences = (t: string) => t.split(/(?<=[.!?])\s+/).filter((s) => s.trim());
const JARGON = /\b(xG|expected goals|de-?vig|implied probability|variance|regression|sample size|per 90|conversion rate|PPG|goal difference of|metrics?|data (shows|suggests)|statistically|baseline)\b/gi;
const NUMBER = /\b\d+(\.\d+)?%?\b/g;

async function main() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await db.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: session is not read-only");
  }
  const now = new Date();
  const rows = await db.prediction.findMany({
    where: { status: "PUBLISHED", publishedAt: { gte: new Date(+now - 3 * 86_400_000) }, marketType: { not: "SAME_GAME_DOUBLE" } },
    select: { id: true, provenance: true, leagueName: true, homeTeam: true, awayTeam: true, market: true, pick: true, confidence: true,
      matchPreview: true, reasoning: true, aiJob: { select: { prompt: true } }, categories: { select: { category: true } } },
    orderBy: { publishedAt: "desc" },
  });
  const free = rows.filter((r) => !isPaidOnlyProvenance(r.provenance) && !r.categories.some((c) => c.category === "VIP" || c.category === "PREMIUM"));
  const lane = (r: (typeof rows)[number]) => { try { return JSON.parse(r.aiJob?.prompt ?? "{}")?.intent ?? "regular"; } catch { return "regular"; } };
  // Readability across every free pick.
  const stats = { n: free.length, previewWords: 0, reasoningWords: 0, longSentences: 0, sentences: 0, jargonHits: 0, numbersPerReasoning: 0 };
  const jargon: Record<string, number> = {};
  for (const r of free) {
    const p = r.matchPreview ?? "", q = r.reasoning ?? "";
    stats.previewWords += words(p).length; stats.reasoningWords += words(q).length;
    for (const s of [...sentences(p), ...sentences(q)]) { stats.sentences++; if (words(s).length > 30) stats.longSentences++; }
    for (const m of `${p} ${q}`.match(JARGON) ?? []) { stats.jargonHits++; jargon[m.toLowerCase()] = (jargon[m.toLowerCase()] ?? 0) + 1; }
    stats.numbersPerReasoning += (q.match(NUMBER) ?? []).length;
  }
  out("readability", { picks: stats.n, avgPreviewWords: Math.round(stats.previewWords / Math.max(1, stats.n)), avgReasoningWords: Math.round(stats.reasoningWords / Math.max(1, stats.n)),
    pctSentencesOver30Words: Math.round((100 * stats.longSentences) / Math.max(1, stats.sentences)), jargonPerPick: Math.round((10 * stats.jargonHits) / Math.max(1, stats.n)) / 10,
    numbersPerReasoning: Math.round((10 * stats.numbersPerReasoning) / Math.max(1, stats.n)) / 10, jargon });
  // A spread of samples: different lanes and categories, most recent first.
  const seen = new Set<string>(); const picked: typeof free = [];
  for (const r of free) { const k = `${lane(r)}|${r.categories.map((c) => c.category).sort().join("+")}`; if (!seen.has(k)) { seen.add(k); picked.push(r); } if (picked.length >= take) break; }
  for (const r of free) { if (picked.length >= take) break; if (!picked.includes(r)) picked.push(r); }
  for (const r of picked) out("sample", { lane: lane(r), categories: r.categories.map((c) => c.category), league: r.leagueName, match: `${r.homeTeam} v ${r.awayTeam}`,
    pick: `${r.market}: ${r.pick}`, confidence: r.confidence, matchPreview: r.matchPreview, reasoning: r.reasoning });
}
main().catch((e) => { console.error(String(e?.message ?? e).slice(0, 500)); process.exit(1); }).finally(() => db.$disconnect());
