// Shadow odds-capture sweep (ODDS_CAPTURE=shadow). Rides the 2-minute
// notifications dispatch; flag off = immediate no-op, zero behaviour change.
// ENTRY: first fresh quote within 3h of publish. CLOSING: fresh quote inside
// 90 minutes pre-kickoff. Append-only via unique(predictionId,kind); a missed
// window is never backfilled with later odds. Median odds (market consensus,
// not best-price outlier) + de-vigged probability. Failure never blocks
// publish/generation/dispatch — caller isolates, sweep also self-contains.
import { prisma } from "@/lib/prisma";
import { oddsCaptureEnabled, validCapture, type OddsCaptureKind } from "@/lib/oddsCapture";
import { toBookmakerSelection, type FixtureOdds } from "@/lib/odds";
import { devigProbability } from "@/lib/marketConfirmed";
import { matchKey } from "@/lib/slug";

export const ENTRY_WINDOW_MS = 3 * 3600_000;
export const CLOSING_WINDOW_MS = 90 * 60_000;
export const QUOTE_MAX_AGE_MS = 2 * 3600_000;

export function captureKindsDue(p: { publishedAt: Date | null; kickoff: Date }, now: Date, existing: Set<string>): OddsCaptureKind[] {
  const kinds: OddsCaptureKind[] = [];
  if (now >= p.kickoff) return kinds;
  if (!existing.has("ENTRY") && p.publishedAt && now.getTime() - p.publishedAt.getTime() <= ENTRY_WINDOW_MS) kinds.push("ENTRY");
  if (!existing.has("CLOSING") && p.kickoff.getTime() - now.getTime() <= CLOSING_WINDOW_MS) kinds.push("CLOSING");
  return kinds;
}

export async function runOddsCaptureSweep(now = new Date()): Promise<{ ran: boolean; captured: number; skipped: number }> {
  if (!oddsCaptureEnabled()) return { ran: false, captured: 0, skipped: 0 };
  let captured = 0, skipped = 0;
  const picks = await prisma.prediction.findMany({
    where: { status: "PUBLISHED", kickoff: { gt: now, lt: new Date(now.getTime() + 72 * 3600_000) }, publishedAt: { not: null } },
    select: { id: true, marketType: true, selection: true, kickoff: true, publishedAt: true, homeTeamApiId: true, awayTeamApiId: true },
    take: 500,
  });
  for (const p of picks) {
    try {
      const existing = new Set((await prisma.predictionOddsCapture.findMany({ where: { predictionId: p.id }, select: { kind: true } })).map((r) => r.kind));
      const kinds = captureKindsDue({ publishedAt: p.publishedAt, kickoff: p.kickoff! }, now, existing);
      if (!kinds.length) continue;
      const key = matchKey(p); if (!key) { skipped++; continue; }
      const cache = await prisma.fixtureOddsCache.findUnique({ where: { matchKey: key } });
      if (!cache?.oddsJson || !cache.fetchedAt || now.getTime() - cache.fetchedAt.getTime() > QUOTE_MAX_AGE_MS) { skipped++; continue; }
      const odds = cache.oddsJson as unknown as FixtureOdds;
      const mapped = toBookmakerSelection(p.marketType, p.selection);
      if (!mapped) { skipped++; continue; }
      const sel = odds.markets?.find((m) => m.market === mapped.market)?.selections.find((s) =>
        s.value.trim().toLowerCase() === mapped.value.trim().toLowerCase() ||
        s.value.split("/").map((x) => x.trim().toLowerCase()).sort().join("/") === mapped.value.split("/").map((x) => x.trim().toLowerCase()).sort().join("/"));
      const devig = devigProbability(odds, mapped.market, mapped.value);
      if (!sel || !(sel.median > 1) || !devig) { skipped++; continue; }
      for (const kind of kinds) {
        if (!validCapture({ kind, odds: sel.median, bookmakerCount: sel.bookmakers, capturedAt: now, kickoff: p.kickoff! })) continue;
        await prisma.predictionOddsCapture.create({
          data: { predictionId: p.id, kind, odds: sel.median, deviggedProb: devig.probability / 100, bookmakerCount: sel.bookmakers, source: "fixture-odds-cache-median", capturedAt: now, kickoff: p.kickoff! },
        }).then(() => captured++).catch(() => { /* unique race: already captured */ });
      }
    } catch { skipped++; }
  }
  return { ran: true, captured, skipped };
}
