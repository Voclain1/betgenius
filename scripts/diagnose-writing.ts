/**
 * READ-ONLY: samples of published FREE match previews and reasoning, for an
 * editorial review. Free published text is already public on the site; paid
 * picks' text is never printed (the repository and its CI logs are public).
 * Also basic readability numbers across all free picks of the last 3 days.
 *
 *   REQUIRE_READ_ONLY=1 npx tsx scripts/diagnose-writing.ts [samples] [since ISO]
 *
 * With "since" (a deploy time), also compares free picks written after it with
 * those written in the 3 days before: length, sentence length, initials,
 * caveats, references to "the data", and generations rejected because the
 * reasoning did not match its pick. Aggregates only, plus free samples.
 */
import { PrismaClient } from "@prisma/client";
import { isPaidOnlyProvenance } from "../src/lib/paidOnly";
import { DATA_CAVEAT } from "../src/lib/ai/readerClarity";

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
  const sinceArg = process.argv[3];
  if (sinceArg) {
    const since = new Date(sinceArg);
    const recent = await db.prediction.findMany({
      where: { createdAt: { gte: new Date(+since - 3 * 86_400_000) }, marketType: { not: "SAME_GAME_DOUBLE" }, status: { in: ["PUBLISHED", "PENDING_REVIEW", "DRAFT"] } },
      select: { provenance: true, status: true, createdAt: true, leagueName: true, homeTeam: true, awayTeam: true, market: true, pick: true, matchPreview: true, reasoning: true, categories: { select: { category: true } } },
      orderBy: { createdAt: "desc" },
    });
    const freeRecent = recent.filter((r) => !isPaidOnlyProvenance(r.provenance) && !r.categories.some((c) => c.category === "VIP" || c.category === "PREMIUM"));
    const INITIALS = /(?<![\p{L}.])\p{Lu}\.\s\p{Lu}[\p{L}'’-]+/u;
    const DATA_REF = /\b(?:in|from)\s+the\s+data\b|\bthe\s+data\s+(?:does|did)\s+not\b/i;
    const measure = (rows: typeof freeRecent) => {
      const m = { picks: rows.length, published: rows.filter((r) => r.status === "PUBLISHED").length, avgPreviewWords: 0, avgReasoningWords: 0, pctSentencesOver30Words: 0, withInitials: 0, withCaveat: 0, withDataReference: 0 };
      let pw = 0, rw = 0, sent = 0, long = 0;
      for (const r of rows) {
        const p = r.matchPreview ?? "", q = r.reasoning ?? "", t = `${p}\n${q}`;
        pw += words(p).length; rw += words(q).length;
        for (const x of sentences(t)) { sent++; if (words(x).length > 30) long++; }
        if (INITIALS.test(t)) m.withInitials++;
        if (sentences(t).some((x) => DATA_CAVEAT.test(x))) m.withCaveat++;
        if (DATA_REF.test(t)) m.withDataReference++;
      }
      m.avgPreviewWords = Math.round(pw / Math.max(1, rows.length)); m.avgReasoningWords = Math.round(rw / Math.max(1, rows.length));
      m.pctSentencesOver30Words = Math.round((100 * long) / Math.max(1, sent));
      return m;
    };
    const after = freeRecent.filter((r) => r.createdAt >= since), before = freeRecent.filter((r) => r.createdAt < since);
    const jobs = await db.aIJob.count({ where: { createdAt: { gte: since } } });
    const errs = await db.generationAttempt.findMany({ where: { lastAttemptAt: { gte: since }, lastError: { not: null } }, select: { lastError: true } });
    const errKinds: Record<string, number> = {};
    for (const e of errs) { const k = /did not match its pick/.test(e.lastError!) ? "PICK_CONSISTENCY" : /Unsupported claim/.test(e.lastError!) ? "EVIDENCE_CLAIM" : /terminolog|house voice|internal term/i.test(e.lastError!) ? "HOUSE_VOICE" : /certain/i.test(e.lastError!) ? "CERTAINTY" : (e.lastError!.slice(0, 60)); errKinds[k] = (errKinds[k] ?? 0) + 1; }
    out("since-deploy", { since: since.toISOString(), modelJobsSince: jobs, before: measure(before), after: measure(after), generationErrorsSince: errKinds });
    for (const r of after.filter((x) => x.status === "PUBLISHED").slice(0, 3)) out("after-sample", { league: r.leagueName, match: `${r.homeTeam} v ${r.awayTeam}`, pick: `${r.market}: ${r.pick}`, matchPreview: r.matchPreview, reasoning: r.reasoning });
  }
  // One fixture the owner flagged (argv[4] = "Home|Away" substrings): when it
  // was written, and the absence list the model was given (public team news).
  const lookup = process.argv[4];
  if (lookup) {
    const [h, a] = lookup.split("|");
    const preds = await db.prediction.findMany({
      where: { homeTeam: { contains: h, mode: "insensitive" }, awayTeam: { contains: a, mode: "insensitive" }, kickoff: { gte: new Date(+now - 2 * 86_400_000) } },
      select: { provenance: true, status: true, market: true, pick: true, createdAt: true, publishedAt: true, kickoff: true, homeTeamApiId: true, awayTeamApiId: true,
        categories: { select: { category: true } }, aiJob: { select: { createdAt: true, model: true, context: true } } },
    });
    for (const p of preds.filter((r) => !isPaidOnlyProvenance(r.provenance) && !r.categories.some((c) => c.category === "VIP" || c.category === "PREMIUM"))) {
      const ctx = p.aiJob?.context as any;
      const d = ctx?.digest ?? ctx;
      const team = (t: any) => t ? { name: t.name, availabilityAsOf: t.availabilityAsOf ?? null, availability: (t.availability ?? []).map((e: any) => `${e.player} | ${e.reason} | ${e.kind}`), last5Dates: (t.last5 ?? []).map((f: any) => `${f.date} ${f.competition}`) } : null;
      out("fixture-lookup", { pick: `${p.market}: ${p.pick}`, status: p.status, createdAt: p.createdAt, publishedAt: p.publishedAt, kickoff: p.kickoff, jobAt: p.aiJob?.createdAt ?? null, model: p.aiJob?.model ?? null,
        prompted: d?.teams ? { home: team(d.teams.home), away: team(d.teams.away) } : "no stored digest" });
    }
    const caches = await db.teamEnrichmentCache.findMany({ where: { teamApiId: { in: preds.flatMap((p) => [p.homeTeamApiId, p.awayTeamApiId]).filter((x): x is number => x != null) } }, select: { teamApiId: true, teamName: true, fetchedAt: true, teamDigestJson: true } });
    for (const c of caches) { const t = c.teamDigestJson as any; out("team-cache-now", { team: c.teamName, fetchedAt: c.fetchedAt, availabilityAsOf: t?.availabilityAsOf ?? null, availability: (t?.availability ?? []).map((e: any) => `${e.player} | ${e.reason} | ${e.kind}`) }); }
  }
  // A spread of samples: different lanes and categories, most recent first.
  const seen = new Set<string>(); const picked: typeof free = [];
  for (const r of free) { const k = `${lane(r)}|${r.categories.map((c) => c.category).sort().join("+")}`; if (!seen.has(k)) { seen.add(k); picked.push(r); } if (picked.length >= take) break; }
  for (const r of free) { if (picked.length >= take) break; if (!picked.includes(r)) picked.push(r); }
  for (const r of picked) out("sample", { lane: lane(r), categories: r.categories.map((c) => c.category), league: r.leagueName, match: `${r.homeTeam} v ${r.awayTeam}`,
    pick: `${r.market}: ${r.pick}`, confidence: r.confidence, matchPreview: r.matchPreview, reasoning: r.reasoning });
}
main().catch((e) => { console.error(String(e?.message ?? e).slice(0, 500)); process.exit(1); }).finally(() => db.$disconnect());
