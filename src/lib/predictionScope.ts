import { discoveryAccessWhere } from "./predictionVisibility";
import { MIXED_REASSESSMENT_VISIBLE } from "@/lib/reassessment/visibility";
import { ANONYMOUS } from "./entitlement";
import type { InsightFixture } from "@/lib/insights";
import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { computeStat, type WinRateStat } from "@/lib/trackRecord";
import { leagueSlug, teamSlug, matchSlug, matchKey, h2hSlug, h2hPairKey, kickoffDay } from "@/lib/slug";
import { computeH2HStats, type H2HMeeting, type H2HStats } from "@/lib/h2h";
import { getLeagueVisual, leagueLogoUrl, isMajorLeague, MAJOR_LEAGUES } from "@/lib/leagues";
import type { TeamDigest } from "@/lib/ai/digest";
import type { LeagueStandingRow } from "@/lib/enrichment";
import { orderForDisplay } from "@/lib/predictionOrdering";
import { assessMatchEvidence } from "@/lib/matchEvidence";
import { isSubstantiveH2H } from "@/lib/h2hEvidence";
import { missingLeagueCrestTeamIds } from "@/lib/leagueClubIds";
import { loadFavouredTeams } from "@/lib/favouredClubsLoader";

// Backs the four public scope pages: /predictions/league, /team, /match and
// /h2h. Each one resolves its slug with a WHERE on an indexed, denormalised
// slug column (Prediction.leagueSlugKey and friends, maintained by the client
// extension in src/lib/prisma.ts — see the block comment on those columns in
// prisma/schema.prisma).
//
// It used to read EVERY published row and compare a slug computed in JS,
// because leagueName/homeTeam/awayTeam are free text with no index. At 2,278
// published rows that was 4.09 MiB out of Neon PER PAGE RENDER — 91.7% of it
// reasoning/matchPreview/analysisJson for rows that were then discarded — and
// these pages are dynamic (getServerSession opts them out of the route cache),
// so it ran on every request including every crawler hit. Measured with
// pg_stat_statements: 2,278 rows per call, plus 3,710 PredictionCategoryLink
// rows from the categories relation, at ~83 ms.
//
// The fat columns are still selected, but now only for rows the WHERE already
// matched — a handful per page instead of the whole table.

const SCOPED_SELECT = {
  id: true,
  category: true,
  categories: { select: { category: true } },
  provenance: true,
  fixtureApiId: true,
  leagueApiId: true,
  leagueName: true,
  homeTeam: true,
  awayTeam: true,
  homeTeamApiId: true,
  awayTeamApiId: true,
  kickoff: true,
  market: true,
  marketType: true,
  // Small, and read only for rows the WHERE already matched: lets a match
  // page link each pick's market to its hub, guide and record (SEO-503).
  selection: true,
  pick: true,
  overUnder: true,
  odds: true,
  confidence: true,
  reasoning: true,
  matchPreview: true,
  analysisJson: true,
  outcome: true,
  finalHomeScore: true,
  finalAwayScore: true,
  publishedAt: true,
} as const;

/**
 * The subset of SCOPED_SELECT that evidence scoring actually reads.
 *
 * getSubstantiveMatchSlugs is the one caller here that still has to look at
 * every published row — it gates the sitemap, so it scores every fixture, not
 * one. That makes WHAT it selects matter as much as the WHERE does everywhere
 * else. assessMatchEvidence reads matchPreview and analysisJson and nothing
 * else off the row; orderForDisplay needs id/confidence/outcome/kickoff/
 * publishedAt; grouping needs the ids. `reasoning` (1,079 KiB across the
 * table) is read by neither, and the `categories` relation was costing 3,710
 * extra rows per call for a field nothing downstream touches.
 */
const EVIDENCE_SELECT = {
  id: true,
  confidence: true,
  outcome: true,
  kickoff: true,
  publishedAt: true,
  homeTeamApiId: true,
  awayTeamApiId: true,
  leagueApiId: true,
  matchSlugKey: true,
  matchPreview: true,
  analysisJson: true,
} as const;

export type ScopedResult = {
  rows: {
    id: string;
    category: string;
    provenance: string;
    fixtureApiId: number | null;
    /** Every category link, so pages can present a free category over a paid primary (presentedCategory). */
    categories: { category: string }[];
    leagueApiId: number | null;
    leagueName: string | null;
    homeTeam: string | null;
    awayTeam: string | null;
    homeTeamApiId: number | null;
    awayTeamApiId: number | null;
    kickoff: Date | null;
    market: string;
    marketType: string;
    selection: unknown;
    pick: string;
    overUnder: string | null;
    odds: number | null;
    confidence: number;
    reasoning: string;
    matchPreview: string | null;
    analysisJson: unknown;
    outcome: string;
    /** Set once the prediction is settled. */
    finalHomeScore: number | null;
    finalAwayScore: number | null;
    publishedAt: Date | null;
  }[];
  stat: WinRateStat;
};

/**
 * All published predictions whose leagueSlug(leagueName, leagueApiId) matches
 * `slug`, in the site-wide display order: still-pending picks first (strongest
 * first), then settled ones as a reverse-chronological archive. See
 * src/lib/predictionOrdering.ts for why history is not re-ranked.
 */
export const getPublishedByLeagueSlug = cache(async (slug: string): Promise<ScopedResult> => {
  await loadFavouredTeams();
  const matched = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", leagueSlugKey: slug },
    orderBy: { publishedAt: "desc" },
    select: SCOPED_SELECT,
  });
  const rows = orderForDisplay(matched);
  return { rows, stat: computeStat(rows.filter((r) => r.outcome !== "PENDING" && r.marketType !== "CORRECT_SCORE").map((r) => r.outcome)) };
});

/** All published predictions where homeTeam or awayTeam slugs to `slug`, in the same display order as the league scope above. */
export const getPublishedByTeamSlug = cache(async (slug: string): Promise<ScopedResult> => {
  await loadFavouredTeams();
  const matched = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", OR: [{ homeSlugKey: slug }, { awaySlugKey: slug }] },
    orderBy: { publishedAt: "desc" },
    select: SCOPED_SELECT,
  });
  const rows = orderForDisplay(matched);
  return { rows, stat: computeStat(rows.filter((r) => r.outcome !== "PENDING" && r.marketType !== "CORRECT_SCORE").map((r) => r.outcome)) };
});

export type MatchScopedResult = ScopedResult & {
  /** Fixture identity shared by every row, resolved from the first row that carries it. Null only when the slug matched nothing. */
  match: {
    homeTeam: string;
    awayTeam: string;
    homeTeamApiId: number | null;
    awayTeamApiId: number | null;
    kickoff: Date;
    leagueName: string | null;
    leagueApiId: number | null;
    matchKey: string | null;
  } | null;
};

/**
 * Every PUBLISHED prediction for one fixture, across all markets — the data
 * behind /predictions/match/[slug].
 *
 * Aggregation is by matchKey (both team ids + the kickoff's UTC day, see
 * src/lib/slug.ts); the slug is its readable projection and is what the route
 * carries. Rows are matched on the slug the same way the league/team scopes
 * match theirs — computed per row, never parsed — then put in the site-wide
 * display order so the strongest pick for the match leads. Every row here
 * shares one league, so that reduces to confidence descending, but going
 * through the shared comparator gets the `id` tiebreaker with it: a bare
 * confidence sort left equally-confident markets in database order, which is
 * not guaranteed to be the same from one request to the next.
 *
 * `kickoff` on the returned match is the EARLIEST across the rows. Rows for
 * one fixture can disagree on the exact timestamp while agreeing on the day
 * (which is why matchKey is day-grained); picking the earliest makes the
 * header deterministic regardless of row order rather than letting whichever
 * row sorted first decide.
 */
export const getPublishedByMatchSlug = cache(async (slug: string): Promise<MatchScopedResult> => {
  await loadFavouredTeams();
  const matched = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", matchSlugKey: slug },
    orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
    take: 60,
    select: SCOPED_SELECT,
  });
  const rows = orderForDisplay(matched);

  if (rows.length === 0) return { rows, stat: computeStat([]), match: null };

  const withIds = rows.find((r) => r.homeTeamApiId != null && r.awayTeamApiId != null) ?? rows[0];
  const kickoff = rows.reduce((earliest, r) => (r.kickoff! < earliest ? r.kickoff! : earliest), rows[0].kickoff!);

  return {
    rows,
    stat: computeStat(rows.filter((r) => r.outcome !== "PENDING" && r.marketType !== "CORRECT_SCORE").map((r) => r.outcome)),
    match: {
      homeTeam: rows[0].homeTeam!,
      awayTeam: rows[0].awayTeam!,
      homeTeamApiId: withIds.homeTeamApiId,
      awayTeamApiId: withIds.awayTeamApiId,
      kickoff,
      leagueName: rows.find((r) => r.leagueName)?.leagueName ?? null,
      leagueApiId: rows.find((r) => r.leagueApiId != null)?.leagueApiId ?? null,
      matchKey: matchKey({ ...withIds, kickoff }),
    },
  };
});

/**
 * Every fixture that has at least one PUBLISHED prediction, as a
 * matchKey → slug lookup. Callers rendering fixtures from the football API
 * (Recent results, Livescores, Fixtures) use it to link only the matches that
 * actually have a page, leaving the rest as plain text — a link to an empty
 * match page is worse than no link.
 *
 * A plain object rather than a Map because it's handed from server components
 * to the client ones that render those feeds.
 */
export const getPublishedMatchIndex = cache(async (): Promise<Record<string, string>> => {
  return readPublishedMatchIndex({});
});

/** One cup's published matches, preserving matchKey identity even if the
 * provider and publication use different team spellings. Bounded DB query. */
export async function getPublishedMatchIndexForCompetition(leagueApiId: number): Promise<Record<string, string>> {
  return readPublishedMatchIndex({ leagueApiId });
}

async function readPublishedMatchIndex(scope: Prisma.PredictionWhereInput): Promise<Record<string, string>> {
  const rows = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", homeTeam: { not: null }, awayTeam: { not: null }, kickoff: { not: null }, ...scope },
    select: { homeTeam: true, awayTeam: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true },
  });
  const index: Record<string, string> = {};
  for (const r of rows) {
    const key = matchKey(r);
    const slug = matchSlug(r);
    if (key && slug) index[key] = slug;
  }
  return index;
}

export type MatchIndexScope = {
  /** Fixtures between these teams, both sides drawn from the list (a matchKey embeds both ids). */
  teamIds?: number[];
  /** Exact match slugs. */
  slugs?: string[];
  /** Match slugs starting with any of these — "home-vs-away-" when only names are known. */
  slugPrefixes?: string[];
  /** Fixtures kicking off inside this window. */
  kickoff?: { gte: Date; lte: Date };
};

/**
 * getPublishedMatchIndex restricted to the fixtures a caller is actually about
 * to render links for.
 *
 * Same rows-to-index rule as the global index, so for any fixture the scope
 * covers the answer is the one the global index gives. One query, whatever
 * the number of keys, and the WHERE is bounded by the scope — crawler-hot
 * pages (match footer, league page) used to read every published prediction
 * to resolve a handful of links.
 *
 * Not cache()d: callers build a fresh scope object per render, which React's
 * identity-keyed cache could never hit.
 */
export async function getPublishedMatchIndexFor(scope: MatchIndexScope): Promise<Record<string, string>> {
  const clauses: Prisma.PredictionWhereInput[] = [];
  const teamIds = [...new Set(scope.teamIds ?? [])];
  if (teamIds.length) clauses.push({ homeTeamApiId: { in: teamIds }, awayTeamApiId: { in: teamIds } });
  const slugs = [...new Set(scope.slugs ?? [])];
  if (slugs.length) clauses.push({ matchSlugKey: { in: slugs } });
  for (const prefix of new Set(scope.slugPrefixes ?? [])) {
    if (prefix) clauses.push({ matchSlugKey: { startsWith: prefix } });
  }
  if (scope.kickoff) clauses.push({ kickoff: scope.kickoff });
  if (clauses.length === 0) return {};
  return readPublishedMatchIndex({ OR: clauses });
}

export type SearchIndex = {
  teams: { name: string; slug: string }[];
  leagues: { name: string; slug: string; country: string | null }[];
  matches: { label: string; slug: string; date: string }[];
};

/**
 * Everything the nav search can match against, built from the SAME published
 * data the pages themselves resolve against — no separate search index, no
 * search service. A team/league/match appears here only if its page would
 * actually render rows.
 *
 * Shipped whole to the client on first use rather than queried per keystroke
 * (see /api/search): at today's volume it's ~200 entries, and one fetch that
 * makes subsequent typing instant beats a request per keystroke. If the
 * published corpus grows past a few thousand entries this should flip to a
 * server-side query — the shape of the endpoint stays the same either way.
 */
export const getSearchIndex = cache(async (): Promise<SearchIndex> => {
  const [rows, leagues] = await Promise.all([
    prisma.prediction.findMany({
      where: { ...MIXED_REASSESSMENT_VISIBLE, AND: [discoveryAccessWhere(ANONYMOUS)], status: "PUBLISHED", homeTeam: { not: null }, awayTeam: { not: null } },
      select: { homeTeam: true, awayTeam: true, kickoff: true, leagueApiId: true },
      orderBy: [{ kickoff: "desc" }, { id: "asc" }],
      take: 1000,
    }),
    getLeaguesWithPublishedPredictions(),
  ]);

  const teams = new Map<string, { name: string; slug: string }>();
  const matches = new Map<string, { label: string; slug: string; date: string }>();

  for (const r of rows) {
    for (const name of [r.homeTeam, r.awayTeam]) {
      if (!name) continue;
      const slug = teamSlug(name);
      if (slug && !teams.has(slug)) teams.set(slug, { name, slug });
    }
    const slug = matchSlug(r);
    if (slug && !matches.has(slug)) {
      matches.set(slug, {
        label: `${r.homeTeam} vs ${r.awayTeam}`,
        slug,
        date: r.kickoff ? kickoffDay(r.kickoff) : "",
      });
    }
  }

  return {
    teams: [...teams.values()].sort((a, b) => a.name.localeCompare(b.name)),
    leagues: leagues.filter(l => rows.some(r => r.leagueApiId === l.leagueApiId)).map((l) => ({ name: l.name, slug: l.slug, country: l.country })),
    matches: [...matches.values()],
  };
});

export type PublishedTeamIndex = {
  /**
   * teamApiId → the slug that team's OWN published rows resolve to.
   *
   * Keyed by id, resolved to a name-derived slug, because the two sides of the
   * link disagree: a club grid knows the provider's team id and the provider's
   * spelling, while /predictions/team/[slug] resolves rows by slugging the
   * stored prediction names. "Manchester Utd" in a standings row and
   * "Manchester United" on the pick slug differently, so a grid that linked its
   * own spelling would miss a page that exists. This carries the slug the
   * content is actually under.
   */
  byApiId: Record<number, string>;
  /** Every team slug with at least one published prediction — the name-only fallback. */
  slugs: string[];
};

/**
 * Which teams have a team page worth linking to.
 *
 * /predictions/team/[slug] is noindex, follow when no published prediction
 * slugs to it (see its generateMetadata), and standings-derived link lists —
 * the league/cup club grids, the match page's "teams around them in the table"
 * — knew nothing about that. They linked every club in the table, so most of
 * those links landed on an empty, noindexed page: crawl noise, and a reader
 * following one gets nothing.
 *
 * This is the same gate the team page applies to itself, hoisted to one query
 * so a caller can ask about a whole table at once.
 */
export const getPublishedTeamIndex = cache(async (): Promise<PublishedTeamIndex> => {
  return readPublishedTeamIndex({});
});

/**
 * getPublishedTeamIndex restricted to the clubs a caller is about to link —
 * a standings table's worth rather than every published prediction.
 *
 * The rows read are every published row naming one of these team ids on
 * either side (all of them, so the newest-spelling-wins rule for byApiId sees
 * exactly what the global index would), plus every row whose team slug key is
 * one of their name slugs (the name-only fallback). publishedTeamHref gives
 * the global index's answer for every club passed in. One query, whatever the
 * size of the table.
 */
export async function getPublishedTeamIndexFor(teams: { teamId: number | null; teamName: string }[]): Promise<PublishedTeamIndex> {
  const ids = [...new Set(teams.map((t) => t.teamId).filter((id): id is number => id != null))];
  const slugs = [...new Set(teams.map((t) => teamSlug(t.teamName)).filter((slug) => !!slug))];
  const clauses: Prisma.PredictionWhereInput[] = [];
  if (ids.length) clauses.push({ homeTeamApiId: { in: ids } }, { awayTeamApiId: { in: ids } });
  if (slugs.length) clauses.push({ homeSlugKey: { in: slugs } }, { awaySlugKey: { in: slugs } });
  if (clauses.length === 0) return { byApiId: {}, slugs: [] };
  return readPublishedTeamIndex({ AND: [{ OR: clauses }] });
}

async function readPublishedTeamIndex(scope: Prisma.PredictionWhereInput): Promise<PublishedTeamIndex> {
  const rows = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", OR: [{ homeTeam: { not: null } }, { awayTeam: { not: null } }], ...scope },
    orderBy: { publishedAt: "desc" },
    select: { homeTeam: true, awayTeam: true, homeTeamApiId: true, awayTeamApiId: true },
  });

  const byApiId: Record<number, string> = {};
  const slugs = new Set<string>();
  for (const r of rows) {
    for (const [name, apiId] of [
      [r.homeTeam, r.homeTeamApiId],
      [r.awayTeam, r.awayTeamApiId],
    ] as const) {
      if (!name) continue;
      const slug = teamSlug(name);
      if (!slug) continue;
      slugs.add(slug);
      // Rows arrive newest-first, so the first spelling seen for an id is the
      // most recently published one — the same "most recent row wins" rule the
      // team page uses to resolve its own display name.
      if (apiId != null && !(apiId in byApiId)) byApiId[apiId] = slug;
    }
  }

  return { byApiId, slugs: [...slugs] };
}

/**
 * The slug a standings/fixture-derived club should link to, or null when that
 * club has no published prediction and therefore no page worth linking.
 *
 * Id first, spelling second: the id is exact, the name is the fallback for rows
 * published without a team id.
 */
export function publishedTeamHref(index: PublishedTeamIndex, teamId: number | null, teamName: string): string | null {
  const byId = teamId != null ? index.byApiId[teamId] : undefined;
  if (byId) return byId;
  const bySlug = teamSlug(teamName);
  return bySlug && index.slugs.includes(bySlug) ? bySlug : null;
}

export type LeagueClub = { teamId: number | null; teamName: string; crest: string | null; /** Team-page slug, or null when nothing is published for this club yet. */ slug: string | null };

/**
 * The clubs in a league, with a crest each where one can be resolved — backs
 * the club grid on the league page.
 *
 * Same two-tier, degrade-to-null chain the homepage league nav uses, one tier
 * down the object graph: the standings row's own logo first, then
 * TeamEnrichmentCache's cached crest for that team id, then null (the grid
 * renders initials). The cache is read once for the whole grid rather than per
 * club.
 */
export const getLeagueClubs = cache(async (standings: { teamId: number | null; teamName: string; teamLogo: string | null }[]): Promise<LeagueClub[]> => {
  // Cached standings can contain a null teamId despite the TS provider type.
  // Never pass null to Prisma's Int[] filter; retain the club tile by name.
  const needsCrest = missingLeagueCrestTeamIds(standings);
  const [cached, publishedTeams] = await Promise.all([
    needsCrest.length > 0
      ? prisma.teamEnrichmentCache.findMany({
          where: { teamApiId: { in: needsCrest }, fetchedAt: { not: null }, crestUrl: { not: null } },
          select: { teamApiId: true, crestUrl: true },
        })
      : [],
    // Bounded to this table's clubs — the global index read every published
    // prediction to answer this for twenty teams.
    getPublishedTeamIndexFor(standings.map((s) => ({ teamId: s.teamId, teamName: s.teamName }))),
  ]);
  const crestById = new Map(cached.map((c) => [c.teamApiId, c.crestUrl!]));

  // Every club in the table stays in the grid — it describes the league, and
  // dropping half of it would misrepresent the competition. Only the LINK is
  // conditional: a club with nothing published renders as a plain tile rather
  // than as a link into an empty, noindexed team page.
  return standings.map((s) => ({
    teamId: s.teamId,
    teamName: s.teamName,
    crest: s.teamLogo ?? (s.teamId != null ? crestById.get(s.teamId) : undefined) ?? null,
    slug: publishedTeamHref(publishedTeams, s.teamId, s.teamName),
  }));
});

/**
 * meetingsJson is a cached JSON column: older or partial writes can hold a
 * non-array, null goals or an unparseable date. The H2H page and the sitemap
 * evidence scan both consume it, and a single malformed row must degrade to
 * "no record" rather than throw a 5xx for the pairing (Search Console
 * reported 375 h2h server errors, Dec 2026). Only meetings with numeric ids,
 * numeric goals and a real date survive — the same shape trimH2H writes.
 */
export function sanitizeH2HMeetings(value: unknown): H2HMeeting[] {
  if (!Array.isArray(value)) return [];
  return value.filter((m): m is H2HMeeting => {
    if (!m || typeof m !== "object") return false;
    const r = m as Record<string, unknown>;
    return (
      typeof r.fixtureApiId === "number" &&
      typeof r.homeTeamApiId === "number" &&
      typeof r.awayTeamApiId === "number" &&
      typeof r.homeGoals === "number" && Number.isFinite(r.homeGoals) &&
      typeof r.awayGoals === "number" && Number.isFinite(r.awayGoals) &&
      typeof r.homeTeam === "string" && typeof r.awayTeam === "string" &&
      typeof r.date === "string" && !isNaN(new Date(r.date).getTime())
    );
  });
}

export type H2HPageData = {
  /** Null when no published prediction pairs these two teams — the route has nothing to show. */
  pair: {
    teamAName: string;
    teamBName: string;
    teamAApiId: number;
    teamBApiId: number;
    pairKey: string;
  } | null;
  /** Cached meetings, most recent first. Empty when the pair has never met OR the cache hasn't been filled yet — `fetchedAt` is what separates those. */
  meetings: H2HMeeting[];
  stats: H2HStats | null;
  fetchedAt: Date | null;
  /** Published predictions between these two, newest first — the fixtures this record is context for. */
  rows: ScopedResult["rows"];
};

/**
 * Everything /predictions/h2h/[slug] renders.
 *
 * The pair is resolved from published predictions rather than from the slug's
 * two halves: the slug is name-derived (and alphabetically ordered), while
 * every figure on the page keys off API team ids, so the ids have to come from
 * a row that actually names both teams. Any published prediction between the
 * two carries both ids — that's the same resolution the match page does, just
 * without the date.
 *
 * `teamA` is the alphabetically-first side, matching the slug's own ordering,
 * so the page's split columns line up with its URL and title.
 */
export const getH2HBySlug = cache(async (slug: string): Promise<H2HPageData> => {
  const matched = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", h2hSlugKey: slug },
    orderBy: { kickoff: "desc" },
    select: SCOPED_SELECT,
  });
  const rows = orderForDisplay(matched);
  const withIds = rows.find((r) => r.homeTeamApiId != null && r.awayTeamApiId != null);

  if (rows.length === 0 || !withIds) return { pair: null, meetings: [], stats: null, fetchedAt: null, rows };

  // Orient A/B alphabetically, the same way h2hSlug orders the URL.
  const home = { name: withIds.homeTeam!, id: withIds.homeTeamApiId! };
  const away = { name: withIds.awayTeam!, id: withIds.awayTeamApiId! };
  const [teamA, teamB] = teamSlug(home.name) < teamSlug(away.name) ? [home, away] : [away, home];
  const pairKey = h2hPairKey(teamA.id, teamB.id)!;

  const cached = await prisma.h2HCache.findUnique({ where: { pairKey } });
  const meetings = cached?.fetchedAt ? sanitizeH2HMeetings(cached.meetingsJson) : [];

  return {
    pair: { teamAName: teamA.name, teamBName: teamB.name, teamAApiId: teamA.id, teamBApiId: teamB.id, pairKey },
    meetings,
    stats: cached?.fetchedAt ? computeH2HStats(meetings, teamA.id, teamB.id) : null,
    fetchedAt: cached?.fetchedAt ?? null,
    rows,
  };
});

/** Split `items` into consecutive batches of at most `size`. */
function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * How many pairs/fixtures one sitemap evidence batch covers. The corpus-wide
 * evidence sets below are built batch by batch so peak memory is bounded by
 * this, not by the size of the published history. Each batch is a fixed
 * handful of IN-list queries, so this is not an N+1: the query count grows
 * with corpus/BATCH, never with corpus.
 */
export const SITEMAP_EVIDENCE_BATCH = 250;

/**
 * Every H2H slug whose cached record is substantial enough to ask for
 * indexing. isSubstantiveH2H is the rule — the same one the H2H page's robots
 * tag applies — and this only decides how its input is fetched.
 *
 * Distinct (names, ids) combinations come from a GROUP BY rather than one row
 * per published prediction, and the h2h caches are read in batches, each
 * reduced to a yes/no before the next batch loads, so meetingsJson for the
 * whole corpus is never held at once.
 */
export const getSubstantiveH2HSlugs = cache(async (): Promise<Set<string>> => {
  const pairs = await prisma.prediction.groupBy({
    by: ["homeTeam", "awayTeam", "homeTeamApiId", "awayTeamApiId"],
    where: {
      ...MIXED_REASSESSMENT_VISIBLE,
      status: "PUBLISHED",
      homeTeam: { not: null },
      awayTeam: { not: null },
      homeTeamApiId: { not: null },
      awayTeamApiId: { not: null },
    },
  });

  const slugsByPair = new Map<string, Set<string>>();
  for (const row of pairs) {
    const slug = h2hSlug(row.homeTeam, row.awayTeam);
    const pairKey = h2hPairKey(row.homeTeamApiId, row.awayTeamApiId);
    if (!slug || !pairKey) continue;
    const slugs = slugsByPair.get(pairKey);
    if (slugs) slugs.add(slug);
    else slugsByPair.set(pairKey, new Set([slug]));
  }

  const substantive = new Set<string>();
  for (const batch of chunked([...slugsByPair.keys()], SITEMAP_EVIDENCE_BATCH)) {
    const caches = await prisma.h2HCache.findMany({
      where: { pairKey: { in: batch }, fetchedAt: { not: null } },
      select: { pairKey: true, meetingsJson: true },
    });
    for (const cacheRow of caches) {
      const meetings = sanitizeH2HMeetings(cacheRow.meetingsJson);
      if (!isSubstantiveH2H(meetings)) continue;
      for (const slug of slugsByPair.get(cacheRow.pairKey) ?? []) substantive.add(slug);
    }
  }

  return substantive;
});

/**
 * Distinct opponents a team has published predictions against, each with the
 * h2h slug for that pairing — backs the "Head-to-head records" list on a team
 * page. Ordered by how many published picks the pairing has, then by name.
 */
export const getOpponentsForTeamSlug = cache(async (slug: string): Promise<{ name: string; h2hSlug: string; count: number }[]> => {
  const { rows } = await getPublishedByTeamSlug(slug);
  const byOpponent = new Map<string, { name: string; h2hSlug: string; count: number }>();
  for (const r of rows) {
    if (!r.homeTeam || !r.awayTeam) continue;
    const isHome = teamSlug(r.homeTeam) === slug;
    const opponent = isHome ? r.awayTeam : r.homeTeam;
    const pairSlug = h2hSlug(r.homeTeam, r.awayTeam);
    if (!pairSlug || teamSlug(opponent) === slug) continue;
    const existing = byOpponent.get(pairSlug);
    if (existing) existing.count++;
    else byOpponent.set(pairSlug, { name: opponent, h2hSlug: pairSlug, count: 1 });
  }
  return [...byOpponent.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
});

/** Cached venue/referee/round for a fixture, or null if no successful refresh has landed yet — same fetchedAt contract as the team/league reads below. */
export const getFixtureDetail = cache(async (key: string | null) => {
  if (!key) return null;
  const row = await prisma.fixtureDetailCache.findUnique({ where: { matchKey: key } });
  return row?.fetchedAt ? row : null;
});

/**
 * The real venue, crests, competition badge and fixture status behind one
 * fixture's structured data, keyed by matchKey.
 *
 * Exists because the SportsEvent markup on the FEEDS was, until now, four
 * fields wide: the feed pages hold per-market Prediction rows and nothing
 * else, so every event they emitted had no location, no image and no
 * organizer, while the exact same fixture's match page had all three. That
 * asymmetry is what Search Console was reporting — the match pages were fine
 * and the feeds, which outnumber them, were not.
 *
 * Batched deliberately. A feed renders up to 60 rows, so this reads four
 * tables once each and resolves every fixture in memory rather than issuing a
 * lookup per row. Everything degrades to null: a fixture with nothing cached
 * yet produces an event with fewer fields, never an event with invented ones.
 */
export type FixtureEventContext = {
  venue: string | null;
  city: string | null;
  /** Only ever set when `venue` came from the home team's record, which is the only source carrying one. */
  address: string | null;
  homeTeamLogo: string | null;
  awayTeamLogo: string | null;
  leagueLogo: string | null;
  /** API-Football status short code, when the fixture exists in the ingestion table. */
  statusShort: string | null;
};

const EMPTY_EVENT_CONTEXT: FixtureEventContext = {
  venue: null,
  city: null,
  address: null,
  homeTeamLogo: null,
  awayTeamLogo: null,
  leagueLogo: null,
  statusShort: null,
};

/** The context for a fixture that resolved to nothing — shared, so callers can spread it without allocating. */
export function emptyFixtureEventContext(): FixtureEventContext {
  return EMPTY_EVENT_CONTEXT;
}

// Not cache()d, deliberately: React's cache() keys on argument identity, and
// every caller builds a fresh array, so wrapping this would advertise a
// memoization that could never hit. Each page calls it once, from its body.
export async function getFixtureEventContext(
  fixtures: { homeTeamApiId: number | null; awayTeamApiId: number | null; kickoff: Date | string | null; leagueApiId: number | null }[],
): Promise<Map<string, FixtureEventContext>> {
    const out = new Map<string, FixtureEventContext>();

    const keyed = fixtures
      .map((f) => ({ ...f, key: matchKey(f) }))
      .filter((f): f is typeof f & { key: string } => f.key !== null);
    if (keyed.length === 0) return out;

    const keys = [...new Set(keyed.map((f) => f.key))];
    const teamIds = [...new Set(keyed.flatMap((f) => [f.homeTeamApiId, f.awayTeamApiId]).filter((id): id is number => id != null))];
    const leagueIds = [...new Set(keyed.map((f) => f.leagueApiId).filter((id): id is number => id != null))];

    // Bounded to the days actually asked about. Fixture is the ingestion table
    // and spans every season we've ever pulled, so an unbounded scan of it to
    // answer "what is the status of these 60 fixtures" would be the one
    // expensive query on the page.
    const times = keyed.map((f) => new Date(f.kickoff!).getTime()).filter((t) => !isNaN(t));
    const DAY = 24 * 60 * 60_000;
    const window =
      times.length > 0 ? { gte: new Date(Math.min(...times) - DAY), lte: new Date(Math.max(...times) + DAY) } : undefined;

    const [details, teams, leagues, ingested] = await Promise.all([
      prisma.fixtureDetailCache.findMany({
        where: { matchKey: { in: keys }, fetchedAt: { not: null } },
        select: { matchKey: true, detailJson: true },
      }),
      teamIds.length > 0
        ? prisma.teamEnrichmentCache.findMany({
            where: { teamApiId: { in: teamIds }, fetchedAt: { not: null } },
            select: { teamApiId: true, crestUrl: true, venueName: true, venueCity: true, venueAddress: true },
          })
        : [],
      leagueIds.length > 0
        ? prisma.league.findMany({ where: { apiId: { in: leagueIds } }, select: { apiId: true, logo: true } })
        : [],
      teamIds.length > 0 && window
        ? prisma.fixture.findMany({
            where: { kickoff: window, homeTeam: { apiId: { in: teamIds } }, awayTeam: { apiId: { in: teamIds } } },
            select: { status: true, kickoff: true, homeTeam: { select: { apiId: true } }, awayTeam: { select: { apiId: true } } },
          })
        : [],
    ]);

    const detailByKey = new Map(details.map((d) => [d.matchKey, d.detailJson as { venue?: string | null; city?: string | null } | null]));
    const teamById = new Map(teams.map((t) => [t.teamApiId, t]));
    const leagueLogoById = new Map(leagues.map((l) => [l.apiId, l.logo]));
    // Re-keyed through matchKey so a fixture is matched on the same identity
    // every other cache here uses, rather than on a looser team-pair guess.
    const statusByKey = new Map(
      ingested
        .map((f) => [matchKey({ homeTeamApiId: f.homeTeam.apiId, awayTeamApiId: f.awayTeam.apiId, kickoff: f.kickoff }), f.status] as const)
        .filter((entry): entry is [string, string] => entry[0] !== null),
    );

    for (const f of keyed) {
      if (out.has(f.key)) continue;
      const detail = detailByKey.get(f.key);
      const home = f.homeTeamApiId != null ? teamById.get(f.homeTeamApiId) : undefined;
      const away = f.awayTeamApiId != null ? teamById.get(f.awayTeamApiId) : undefined;

      // Fixture-specific venue wins outright. The home team's ground is a
      // FALLBACK, taken whole or not at all: mixing a cached fixture venue with
      // the club's street address would describe two different places as one.
      const fixtureVenue = detail?.venue ?? null;
      const useHomeGround = !fixtureVenue && Boolean(home?.venueName);

      out.set(f.key, {
        venue: fixtureVenue ?? (useHomeGround ? home!.venueName : null),
        city: fixtureVenue ? (detail?.city ?? null) : useHomeGround ? home!.venueCity : null,
        address: useHomeGround ? home!.venueAddress : null,
        homeTeamLogo: home?.crestUrl ?? null,
        awayTeamLogo: away?.crestUrl ?? null,
        leagueLogo: f.leagueApiId != null ? (leagueLogoById.get(f.leagueApiId) ?? null) : null,
        statusShort: statusByKey.get(f.key) ?? null,
      });
    }

    return out;
}

export type LeagueNavItem = {
  slug: string;
  name: string;
  country: string | null;
  leagueApiId: number | null;
  count: number;
  /** Crest/flag URL, or null when we have nothing to show — callers render text-only in that case. */
  crest: string | null;
};

/**
 * Every league that has at least one PUBLISHED prediction, keyed by the same
 * leagueSlug() the /predictions/league/[slug] route resolves against, so every
 * item this returns is guaranteed to land on a page with rows. Ordered by pick
 * count desc (most active leagues first), name as tiebreaker.
 *
 * Crest resolution is two-tier, both degrading to null:
 *   1. getLeagueVisual() — country flag / competition crest for the curated
 *      MAJOR_LEAGUES ids.
 *   2. LeagueEnrichmentCache — a row with a non-null fetchedAt is proof the id
 *      resolved on api-football, so its media CDN league crest exists. This is
 *      what covers leagues outside MAJOR_LEAGUES. (The cache stores no crest
 *      column of its own — see schema.prisma — so it's used as an existence
 *      signal, not as the image source.)
 * Leagues with no leagueApiId at all (manually entered "Other" leagues) get
 * neither and render text-only.
 */
export const getLeaguesWithPublishedPredictions = cache(async (): Promise<LeagueNavItem[]> => {
  const rows = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", leagueName: { not: null } },
    select: { leagueName: true, leagueApiId: true },
  });

  const bySlug = new Map<string, LeagueNavItem>();
  for (const r of rows) {
    const slug = leagueSlug(r.leagueName!, r.leagueApiId);
    const existing = bySlug.get(slug);
    if (existing) {
      existing.count++;
      continue;
    }
    const visual = getLeagueVisual(r.leagueApiId);
    bySlug.set(slug, {
      slug,
      // leagueDisplayName appends the country when the id resolves, which is
      // what keeps England's and Kazakhstan's "Premier League" from rendering
      // as two identical adjacent pills on the homepage.
      name: leagueDisplayName(r.leagueName!, r.leagueApiId),
      country: visual?.country ?? null,
      leagueApiId: r.leagueApiId,
      count: 1,
      crest: visual?.src ?? null,
    });
  }

  const needsCrest = [...bySlug.values()].filter((l) => !l.crest && l.leagueApiId != null).map((l) => l.leagueApiId!);
  if (needsCrest.length > 0) {
    const enriched = await prisma.leagueEnrichmentCache.findMany({
      where: { leagueApiId: { in: needsCrest }, fetchedAt: { not: null } },
      select: { leagueApiId: true },
    });
    const known = new Set(enriched.map((e) => e.leagueApiId));
    for (const l of bySlug.values()) {
      if (!l.crest && l.leagueApiId != null && known.has(l.leagueApiId)) l.crest = leagueLogoUrl(l.leagueApiId);
    }
  }

  return [...bySlug.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
});

/**
 * The MAJOR_LEAGUES subset of `leagues`, ranked by that constant's own curated
 * order (top 5, then internationals, then mid-tier, …) rather than by pick
 * count — "popular" here means the editorial ordering already encoded in
 * MAJOR_LEAGUES, not a second popularity definition.
 */
export function popularLeagues(leagues: LeagueNavItem[]): LeagueNavItem[] {
  return leagues
    .filter((l) => isMajorLeague(l.leagueApiId))
    .sort((a, b) => MAJOR_LEAGUES.findIndex((m) => m.id === a.leagueApiId) - MAJOR_LEAGUES.findIndex((m) => m.id === b.leagueApiId));
}

/** Display name for a league page header — includes the country when the leagueApiId resolves, to disambiguate name collisions (e.g. "Premier League" is England, Kazakhstan, and Belarus). */
export function leagueDisplayName(name: string, leagueApiId: number | null): string {
  const visual = getLeagueVisual(leagueApiId);
  return visual ? `${name} (${visual.country})` : name;
}

// Enrichment cache reads for the team/league pages (src/lib/enrichment.ts is
// the only writer, via the cron at src/app/api/admin/refresh-enrichment).
// `fetchedAt` is the sole freshness signal: null means either "never
// attempted" or "attempted and failed" (e.g. today's free-plan rejection) —
// pages don't distinguish those two, they just hide the section for both.

/** Cached crest/form/stats for a team, or null if no successful refresh has landed yet. */
export const getTeamEnrichment = cache(async (teamApiId: number | null) => {
  if (teamApiId == null) return null;
  const row = await prisma.teamEnrichmentCache.findUnique({ where: { teamApiId } });
  return row?.fetchedAt ? row : null;
});

/**
 * The slice of a team's cache the MATCH page reads — its digest (evidence,
 * stats, team news) and last fixtures (form comparison) — with the same
 * fetchedAt contract as getTeamEnrichment.
 *
 * A separate getter rather than a narrower getTeamEnrichment because the team
 * page genuinely renders the rest of the row (squad, coach). The match page
 * never does, and it is the most-crawled template, so it no longer pulls
 * squadJson/coachJson/statsJson for both sides on every render.
 */
export const getTeamMatchEnrichment = cache(async (teamApiId: number | null) => {
  if (teamApiId == null) return null;
  const row = await prisma.teamEnrichmentCache.findUnique({
    where: { teamApiId },
    select: { teamApiId: true, fetchedAt: true, teamDigestJson: true, lastFixtures: true, coachJson: true, squadFetchedAt: true },
  });
  return row?.fetchedAt ? row : null;
});

/**
 * The Match Insights fixture history for the given teams, keyed by team id.
 * Unlike the trimmed last-five, these rows keep opponent and competition ids,
 * which is what lets the form panel show crests and competition badges for
 * results whose stored evidence predates those fields.
 */
export const getTeamFixtureHistories = cache(async (teamApiIds: Array<number | null>) => {
  const ids = teamApiIds.filter((id): id is number => id != null);
  const out = new Map<number, InsightFixture[]>();
  if (!ids.length) return out;
  const rows = await prisma.teamFixtureHistory.findMany({ where: { teamApiId: { in: ids } }, select: { teamApiId: true, fixtures: true } });
  for (const r of rows) out.set(r.teamApiId, Array.isArray(r.fixtures) ? (r.fixtures as unknown as InsightFixture[]) : []);
  return out;
});

/** Cached standings/upcoming fixtures for a league, or null if no successful refresh has landed yet. */
export const getLeagueEnrichment = cache(async (leagueApiId: number | null) => {
  if (leagueApiId == null) return null;
  const row = await prisma.leagueEnrichmentCache.findUnique({ where: { leagueApiId } });
  return row?.fetchedAt ? row : null;
});

/**
 * The cached TeamDigest for a team, or null when no successful refresh has
 * landed yet.
 *
 * This is the SAME projection the AI prompt is built from (see
 * TeamEnrichmentCache.teamDigestJson in schema.prisma), which is the point: the
 * model and the reader work from one set of numbers rather than two
 * independently-derived ones.
 *
 * `rank`/`points` arrive null — standings are a league-level fetch — and are
 * filled by getMatchTeamDigests below from the league cache the page reads
 * anyway. Falls back to null for rows cached before the column existed; callers
 * degrade to the older statsJson/lastFixtures panels rather than showing gaps.
 */
export const getTeamDigest = cache(async (teamApiId: number | null): Promise<TeamDigest | null> => {
  const row = await getTeamMatchEnrichment(teamApiId);
  if (!row?.teamDigestJson) return null;
  return row.teamDigestJson as unknown as TeamDigest;
});

/**
 * Both sides' digests for one fixture, with league position merged in.
 *
 * One league-cache read serves the rank/points of both teams and the standings
 * neighbourhood the page renders, so this is the only place that read happens
 * — the alternative (each component fetching what it needs) would repeat it
 * three times per page.
 */
export const getMatchTeamDigests = cache(
  async (
    homeTeamApiId: number | null,
    awayTeamApiId: number | null,
    leagueApiId: number | null,
  ): Promise<{ home: TeamDigest | null; away: TeamDigest | null; standings: LeagueStandingRow[] | null }> => {
    const [home, away, league] = await Promise.all([
      getTeamDigest(homeTeamApiId),
      getTeamDigest(awayTeamApiId),
      getLeagueEnrichment(leagueApiId),
    ]);

    const standings = (league?.standingsJson as unknown as LeagueStandingRow[] | null) ?? null;

    // Mutating a copy rather than the cached object: React's cache() hands the
    // same instance to every caller in a request, so writing rank onto it would
    // leak into whatever else read that team this render.
    const withRank = (d: TeamDigest | null, teamApiId: number | null): TeamDigest | null => {
      if (!d || !standings || teamApiId == null) return d;
      const row = standings.find((r) => r.teamId === teamApiId);
      if (!row) return d;
      return { ...d, rank: row.rank, points: row.points };
    };

    return { home: withRank(home, homeTeamApiId), away: withRank(away, awayTeamApiId), standings };
  },
);

/**
 * Cached head-to-head meetings for a team pair, most recent first.
 *
 * Keyed by the pair rather than by slug (getH2HBySlug above), because the match
 * page already holds both team ids and has no reason to round-trip through a
 * name-derived slug to reach the same row.
 *
 * An empty array is returned both for "never met" and "not fetched yet" — the
 * caller renders nothing either way, which is the same behaviour, so the
 * distinction the H2H page draws via fetchedAt isn't needed here.
 */
export const getH2HMeetings = cache(async (teamAApiId: number | null, teamBApiId: number | null): Promise<H2HMeeting[]> => {
  const key = h2hPairKey(teamAApiId, teamBApiId);
  if (!key) return [];
  const row = await prisma.h2HCache.findUnique({ where: { pairKey: key } });
  if (!row?.fetchedAt) return [];
  return (row.meetingsJson as unknown as H2HMeeting[] | null) ?? [];
});

/**
 * Every match slug whose page would ask to be indexed.
 *
 * The match page is `noindex, follow` until it clears the evidence bar (see
 * src/lib/matchEvidence.ts and the robots gate in
 * /predictions/match/[slug]/page.tsx). The sitemap has to gate on the SAME
 * condition: listing a noindexed URL asks Google to crawl a page that then
 * tells it not to index — the parity error a site audit reports, and a waste
 * of crawl budget on exactly the thin pages the noindex exists to keep out.
 *
 * Batched rather than per-slug on purpose. The page reaches its evidence
 * through getPublishedByMatchSlug + getMatchTeamDigests + getH2HMeetings, each
 * of which scans or round-trips per fixture; running that once per match would
 * make the sitemap O(fixtures x scan). This reads the same four tables once
 * each and scores every fixture in memory, off the same rows and the same
 * fetchedAt semantics the page getters apply.
 *
 * Rank/points are NOT merged into the digests here, unlike getMatchTeamDigests:
 * no evidence signal reads them (standings are scored from the league table
 * directly), so merging would cost a copy per team and change nothing.
 *
 * Run in batches of SITEMAP_EVIDENCE_BATCH fixtures. A fixture's evidence
 * depends only on its own rows and its own teams/league/pair caches, so
 * scoring batch by batch is exactly the same computation as scoring the whole
 * corpus at once — it just never holds every preview, analysis and cache blob
 * in memory together. That is what took this route to the 2 GB function
 * ceiling when it ran as a single read.
 */
export const getSubstantiveMatchSlugs = cache(async (): Promise<Set<string>> => {
  const distinct = await prisma.prediction.groupBy({
    by: ["matchSlugKey"],
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", matchSlugKey: { not: null } },
    orderBy: { matchSlugKey: "asc" },
  });
  const slugs = distinct.map((d) => d.matchSlugKey).filter((slug): slug is string => !!slug);

  const substantive = new Set<string>();
  for (const batch of chunked(slugs, SITEMAP_EVIDENCE_BATCH)) {
    for (const slug of await substantiveMatchSlugsIn(batch)) substantive.add(slug);
  }
  return substantive;
});

/** The evidence gate for one batch of match slugs — the body getSubstantiveMatchSlugs used to run over the whole corpus. */
async function substantiveMatchSlugsIn(batch: string[]): Promise<Set<string>> {
  const rows = await prisma.prediction.findMany({
    where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", matchSlugKey: { in: batch } },
    orderBy: { publishedAt: "desc" },
    select: EVIDENCE_SELECT,
  });

  // Grouped and ordered exactly as getPublishedByMatchSlug does, so the
  // preview/analysis this scores are the ones that page would surface.
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const slug = r.matchSlugKey;
    if (!slug) continue;
    const group = groups.get(slug);
    if (group) group.push(r);
    else groups.set(slug, [r]);
  }

  const teamIds = new Set<number>();
  const leagueIds = new Set<number>();
  const pairKeys = new Set<string>();
  const shaped = new Map<string, { rows: typeof rows; homeTeamApiId: number | null; awayTeamApiId: number | null; leagueApiId: number | null }>();

  for (const [slug, unordered] of groups) {
    const ordered = orderForDisplay(unordered);
    const withIds = ordered.find((r) => r.homeTeamApiId != null && r.awayTeamApiId != null) ?? ordered[0];
    const leagueApiId = ordered.find((r) => r.leagueApiId != null)?.leagueApiId ?? null;
    shaped.set(slug, { rows: ordered, homeTeamApiId: withIds.homeTeamApiId, awayTeamApiId: withIds.awayTeamApiId, leagueApiId });

    for (const id of [withIds.homeTeamApiId, withIds.awayTeamApiId]) if (id != null) teamIds.add(id);
    if (leagueApiId != null) leagueIds.add(leagueApiId);
    const pairKey = h2hPairKey(withIds.homeTeamApiId, withIds.awayTeamApiId);
    if (pairKey) pairKeys.add(pairKey);
  }

  const [teamCaches, leagueCaches, h2hCaches] = await Promise.all([
    teamIds.size
      ? prisma.teamEnrichmentCache.findMany({
          where: { teamApiId: { in: [...teamIds] } },
          select: { teamApiId: true, fetchedAt: true, teamDigestJson: true },
        })
      : [],
    leagueIds.size
      ? prisma.leagueEnrichmentCache.findMany({
          where: { leagueApiId: { in: [...leagueIds] } },
          select: { leagueApiId: true, fetchedAt: true, standingsJson: true },
        })
      : [],
    pairKeys.size
      ? prisma.h2HCache.findMany({
          where: { pairKey: { in: [...pairKeys] } },
          select: { pairKey: true, fetchedAt: true, meetingsJson: true },
        })
      : [],
  ]);

  // `fetchedAt` null means "never landed" for all three caches — the same rule
  // getTeamEnrichment/getLeagueEnrichment/getH2HMeetings apply before handing
  // anything to the page.
  const digestByTeam = new Map<number, TeamDigest | null>(
    teamCaches.map((c) => [c.teamApiId, c.fetchedAt && c.teamDigestJson ? (c.teamDigestJson as unknown as TeamDigest) : null]),
  );
  const standingsByLeague = new Map<number, LeagueStandingRow[] | null>(
    leagueCaches.map((c) => [c.leagueApiId, c.fetchedAt ? ((c.standingsJson as unknown as LeagueStandingRow[] | null) ?? null) : null]),
  );
  const meetingsByPair = new Map<string, H2HMeeting[]>(
    h2hCaches.map((c) => [c.pairKey, c.fetchedAt ? ((c.meetingsJson as unknown as H2HMeeting[] | null) ?? []) : []]),
  );

  const substantive = new Set<string>();
  for (const [slug, m] of shaped) {
    const pairKey = h2hPairKey(m.homeTeamApiId, m.awayTeamApiId);
    const evidence = assessMatchEvidence({
      homeDigest: m.homeTeamApiId != null ? digestByTeam.get(m.homeTeamApiId) ?? null : null,
      awayDigest: m.awayTeamApiId != null ? digestByTeam.get(m.awayTeamApiId) ?? null : null,
      standings: m.leagueApiId != null ? standingsByLeague.get(m.leagueApiId) ?? null : null,
      homeTeamApiId: m.homeTeamApiId,
      awayTeamApiId: m.awayTeamApiId,
      h2hMeetings: pairKey ? meetingsByPair.get(pairKey) ?? [] : [],
      matchPreview: m.rows.find((r) => r.matchPreview)?.matchPreview ?? null,
      analysisJson: m.rows.find((r) => r.analysisJson)?.analysisJson ?? null,
    });
    if (evidence.substantive) substantive.add(slug);
  }

  return substantive;
}

/** Original model evidence for this match only; never shipped to a client component. */
export const getMatchEditorialEvidence = cache(async (slug: string) => prisma.prediction.findMany({
  where: { ...MIXED_REASSESSMENT_VISIBLE, status: "PUBLISHED", matchSlugKey: slug },
  orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
  take: 60,
  select: { id: true, marketConfirmation: true, aiJob: { select: { context: true, createdAt: true } } },
}));

/** Cached prices only. Reading a match page never refreshes bookmaker quotes. */
export const getMatchOdds = cache(async (key: string | null) => key ? prisma.fixtureOddsCache.findUnique({where:{matchKey:key},select:{fixtureApiId:true,oddsJson:true,fetchedAt:true}}) : null);
