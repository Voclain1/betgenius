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

  // What each paid call produced (last 7 days, calls older than 12h so their
  // picks have had time to be decided): published, or paid for and never shown.
  const fateFrom = new Date(now - 7 * D), fateTo = new Date(now - 12 * 3_600_000);
  const fateJobs = await prisma.aIJob.findMany({
    where: { createdAt: { gte: fateFrom, lte: fateTo }, status: { not: "FAILED" } },
    select: { id: true, prompt: true, model: true, promptTokens: true, outputTokens: true },
  });
  const preds = await prisma.prediction.findMany({
    where: { aiJobId: { in: fateJobs.map((j) => j.id) } },
    select: { aiJobId: true, status: true, publishedAt: true },
  });
  const byJob = new Map<string, typeof preds>();
  for (const p of preds) (byJob.get(p.aiJobId!) ?? byJob.set(p.aiJobId!, []).get(p.aiJobId!)!).push(p);
  type Fate = { calls: number; usd: number; published: number; publishedUsd: number; archivedUnseen: number; archivedUnseenUsd: number; waiting: number; waitingUsd: number; noPick: number; noPickUsd: number };
  const fates = new Map<string, Fate>();
  for (const j of fateJobs) {
    const usd = estimateCostUsd(j.model, j.promptTokens ?? 0, j.outputTokens ?? 0);
    const f = fates.get(passOf(j.prompt)) ?? { calls: 0, usd: 0, published: 0, publishedUsd: 0, archivedUnseen: 0, archivedUnseenUsd: 0, waiting: 0, waitingUsd: 0, noPick: 0, noPickUsd: 0 };
    f.calls++; f.usd += usd;
    const ps = byJob.get(j.id) ?? [];
    if (!ps.length) { f.noPick++; f.noPickUsd += usd; }
    else if (ps.some((p) => p.publishedAt || p.status === "PUBLISHED")) { f.published++; f.publishedUsd += usd; }
    else if (ps.every((p) => p.status === "ARCHIVED" || p.status === "REJECTED")) { f.archivedUnseen++; f.archivedUnseenUsd += usd; }
    else { f.waiting++; f.waitingUsd += usd; }
    fates.set(passOf(j.prompt), f);
  }
  const tot = { calls: 0, usd: 0, published: 0, publishedUsd: 0, archivedUnseen: 0, archivedUnseenUsd: 0, waiting: 0, waitingUsd: 0, noPick: 0, noPickUsd: 0 } as Fate;
  for (const [p, f] of [...fates].sort((x, y) => y[1].usd - x[1].usd)) {
    for (const k of Object.keys(tot) as (keyof Fate)[]) tot[k] += f[k];
    out("fate", { pass: p, ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, k.endsWith("Usd") || k === "usd" ? r2(v) : v])) });
  }
  out("fateTotal", Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, k.endsWith("Usd") || k === "usd" ? r2(v) : v])));
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
