/**
 * Read-only: where the model spend goes. Reads AIJob (every model call the app
 * makes is recorded with its token counts), prices it with the panel's price
 * table, and compares the last N days with the month before. Counts only.
 *   REQUIRE_READ_ONLY=1 npx tsx scripts/diagnose-ai-spend.ts [recentDays] [baselineDays]
 */
import { prisma } from "../src/lib/prisma";
import { estimateCostUsd, passOf, providerOf } from "../src/lib/generation/stats";

const out = (section: string, data: object) => console.log(JSON.stringify({ section, ...data }));
const D = 86_400_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });

async function main() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await prisma.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: session is not read-only");
  }
  const recent = Number(process.argv[2] ?? 5), base = Number(process.argv[3] ?? 30);
  const now = Date.now(), cut = new Date(now - recent * D), from = new Date(now - (recent + base) * D);
  const jobs = await prisma.aIJob.findMany({
    where: { createdAt: { gte: from } },
    select: { prompt: true, model: true, status: true, promptTokens: true, outputTokens: true, createdAt: true },
  });
  type Acc = { calls: number; failed: number; rejected: number; inTok: number; outTok: number; usd: number; anthropicUsd: number };
  const acc = () => ({ calls: 0, failed: 0, rejected: 0, inTok: 0, outTok: 0, usd: 0, anthropicUsd: 0 } as Acc);
  const byDay = new Map<string, Acc & { byProvider: Record<string, number> }>();
  const byPass = new Map<string, { recent: Acc; base: Acc }>();
  const byModel = new Map<string, { recent: Acc; base: Acc }>();
  const add = (a: Acc, j: (typeof jobs)[number], usd: number) => {
    a.calls++; if (j.status === "FAILED") a.failed++; if (j.status === "REJECTED") a.rejected++;
    a.inTok += j.promptTokens ?? 0; a.outTok += j.outputTokens ?? 0; a.usd += usd;
    if (providerOf(j.model) === "anthropic") a.anthropicUsd += usd;
  };
  for (const j of jobs) {
    const usd = estimateCostUsd(j.model, j.promptTokens ?? 0, j.outputTokens ?? 0);
    const d = byDay.get(day(j.createdAt)) ?? Object.assign(acc(), { byProvider: {} as Record<string, number> });
    add(d, j, usd); d.byProvider[providerOf(j.model)] = (d.byProvider[providerOf(j.model)] ?? 0) + 1;
    byDay.set(day(j.createdAt), d);
    const win = j.createdAt >= cut ? "recent" : "base";
    const p = byPass.get(passOf(j.prompt)) ?? { recent: acc(), base: acc() }; add(p[win], j, usd); byPass.set(passOf(j.prompt), p);
    const m = byModel.get(j.model) ?? { recent: acc(), base: acc() }; add(m[win], j, usd); byModel.set(j.model, m);
  }
  const fmt = (a: Acc, days: number) => ({ calls: a.calls, perDay: r2(a.calls / days), failed: a.failed, rejected: a.rejected,
    avgIn: a.calls ? Math.round(a.inTok / a.calls) : 0, avgOut: a.calls ? Math.round(a.outTok / a.calls) : 0, usd: r2(a.usd), usdPerDay: r2(a.usd / days), anthropicUsd: r2(a.anthropicUsd) });
  for (const [d, a] of [...byDay].sort()) out("day", { day: d, ...fmt(a, 1), byProvider: a.byProvider });
  for (const [m, a] of [...byModel].sort((x, y) => y[1].recent.usd - x[1].recent.usd)) out("model", { model: m, recent: fmt(a.recent, recent), baseline: fmt(a.base, base) });
  for (const [p, a] of [...byPass].sort((x, y) => y[1].recent.usd - x[1].recent.usd)) out("pass", { pass: p, recent: fmt(a.recent, recent), baseline: fmt(a.base, base) });
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
