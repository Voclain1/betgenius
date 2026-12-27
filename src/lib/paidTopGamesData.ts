import { prisma } from "@/lib/prisma";
import { leaguePriorityRank } from "@/lib/leagues";
import { matchKey } from "@/lib/slug";
import { suggestTopGames, type TopGameSuggestion } from "@/lib/paidTopGames";
export async function loadTopGameSuggestions(now = new Date()): Promise<TopGameSuggestion[]> {
  const rows = await prisma.prediction.findMany({
    where: { kickoff: { gte: new Date(now.getTime() + 48 * 3600e3), lte: new Date(now.getTime() + 120 * 3600e3) },
      status: { in: ["DRAFT", "PENDING_REVIEW", "APPROVED", "PUBLISHED"] } },
    orderBy: [{ kickoff: "asc" }], take: 600,
    select: { id: true, fixtureApiId: true, leagueApiId: true, leagueName: true, homeTeam: true, awayTeam: true,
      homeTeamApiId: true, awayTeamApiId: true, kickoff: true, confidence: true, status: true,
      categories: { select: { category: true } } },
  });
  const keys = [...new Set(rows.map((r) => matchKey(r)).filter((k): k is string => !!k))];
  const odds = keys.length ? await prisma.fixtureOddsCache.findMany({ where: { matchKey: { in: keys } }, select: { matchKey: true, bookmakerCount: true } }) : [];
  const priced = new Set(odds.filter((o) => (o.bookmakerCount ?? 0) > 0).map((o) => o.matchKey));
  return suggestTopGames(rows.filter((r) => r.kickoff).map((r) => ({
    ...r, kickoff: r.kickoff!, categories: r.categories.map((c) => c.category),
    leagueRank: leaguePriorityRank(r.leagueApiId), priced: priced.has(matchKey(r) ?? ""),
  })), now);
}
