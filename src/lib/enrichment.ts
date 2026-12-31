// Team/league enrichment cache — refreshed on a cron (see
// src/app/api/admin/refresh-enrichment/route.ts), read-only from pages (see
// getTeamEnrichment/getLeagueEnrichment in src/lib/predictionScope.ts). Pages
// never call the football API live; this module is the only writer.
//
// Scope is deliberately narrow: only teams/leagues referenced by real
// PUBLISHED predictions, not the whole football universe — mirrors the
// full-scan-then-dedupe-in-JS posture predictionScope.ts already uses at this
// data volume (see its file comment) rather than adding new indexes.
import { captureFixtureResults } from "@/lib/fixtureResultCapture";
import { Prisma } from "@prisma/client";
import { ODDS_NEAR_KICKOFF_WINDOW_MS } from "./oddsCadence";
export { ODDS_NEAR_KICKOFF_WINDOW_MS } from "./oddsCadence";
import { prisma } from "@/lib/prisma";
import {
  getTeamById,
  getTeamContext,
  getStandings,
  getFixturesByLeague,
  getFixturesByDate,
  getHeadToHead,
  getTopScorers,
  getTopAssists,
  getTopYellowCards,
  getSquad,
  getCoaches,
  getTeamPlayerStats,
  resolveSeason,
  getOdds,
  type FixtureRow,
  type StandingsEntry,
  type StandingsSplit,
  type PlayerStatEntry,
  type CoachEntry,
} from "@/lib/football/api-football";
import { hasBudget } from "@/lib/football/usage";
import { matchKey, kickoffDay, h2hPairKey } from "@/lib/slug";
import { leaguePriorityRank, LEAGUE_PRIORITY_ORDER, LEAGUE_CATALOGUE } from "@/lib/leagues";
import { trimH2H } from "@/lib/h2h";
import { trimOdds } from "@/lib/odds";
import { buildTeamDigest, type TeamDigest } from "@/lib/ai/digest";
import { cupSupports } from "@/lib/cupConfig";
import { DEDICATED_PAID_PROVENANCES } from "@/lib/geniusCuration";

export type TeamTarget = {
  teamApiId: number;
  teamName: string | null;
  leagueApiId: number | null;
  /** Kickoff used for season resolution. */
  kickoff: Date | null;
  /** Soonest FUTURE kickoff for this team, which is what the refresh priority tiers key on. Null when the team has no upcoming fixture. */
  nextKickoff?: Date | null;
};
export type LeagueTarget = { leagueApiId: number; kickoff: Date | null };
export type FixtureTarget = { matchKey: string; homeTeamApiId: number; awayTeamApiId: number; kickoffDay: string };
export type H2HTarget = { pairKey: string; teamAApiId: number; teamBApiId: number; latestKickoff: Date | null };

/** Meetings requested per pair. 10 covers both the "last 5" and "last 10" views the H2H page shows, in one call. */
export const H2H_FETCH_LAST = 10;

// Shapes stored in TeamEnrichmentCache/LeagueEnrichmentCache's Json columns —
// shared with the read side (TeamEnrichmentPanel/LeagueEnrichmentPanel) so
// both sides agree on what's actually in the cache without re-deriving it.
export type TeamStatsSummary = { played: number | null; win: number | null; draw: number | null; loss: number | null; goalsFor: number | null; goalsAgainst: number | null };
/**
 * `goalsFor`/`goalsAgainst` are the team's own goals in that fixture, and feed
 * the goal-difference half of the form rating (src/lib/form.ts). They're
 * optional because rows cached before this field existed don't carry them —
 * the rating degrades to results-only for those until the next refresh rather
 * than treating a missing score as 0-0.
 */
export type TeamFixtureSummary = {
  opponent: string;
  result: string;
  date: string;
  venue: "home" | "away";
  goalsFor?: number | null;
  goalsAgainst?: number | null;
};
/** Played/won/drawn/lost + goals for one split of a standings row. */
export type LeagueStandingSplit = { played: number; win: number; draw: number; loss: number; goalsFor: number; goalsAgainst: number };

/**
 * A standings row. The top-level played/win/... fields are the OVERALL split,
 * kept flat for backward compatibility with rows cached before the splits
 * existed; `home`/`away` are the same numbers restricted to matches played at
 * each venue.
 *
 * api-football returns all three in a single /standings response — the Home
 * and Away views cost no extra call. They're optional only because rows cached
 * before this field was added don't carry them, in which case the league page
 * offers Overall alone rather than empty tables.
 */
export type LeagueStandingRow = {
  rank: number;
  teamId: number;
  teamName: string;
  teamLogo: string | null;
  points: number;
  played: number;
  win: number;
  draw: number;
  loss: number;
  goalsFor: number;
  goalsAgainst: number;
  form: string | null;
  home?: LeagueStandingSplit | null;
  away?: LeagueStandingSplit | null;
  /**
   * The competition's own label for this position — "Relegation", "Promotion -
   * Champions League (League phase)". Comes off the same /standings response as
   * everything else here, so it costs nothing, and it is what lets the match
   * page say what is at stake without inferring it from rank arithmetic (which
   * would need per-competition rules this app doesn't have).
   *
   * Null for mid-table rows, which is itself meaningful: no label means nothing
   * is at stake there. Optional because rows cached before this field don't
   * carry it.
   */
  zone?: string | null;
};
export type LeagueUpcomingFixture = {
  id: number;
  date: string;
  homeTeam: string;
  awayTeam: string;
  homeLogo: string | null;
  awayLogo: string | null;
  /** Team ids. Optional: rows cached before they were stored carry only the names (see upcomingTeamIds). */
  homeId?: number | null;
  awayId?: number | null;
};

/** A cached upcoming fixture's team ids, from the stored ids or, on older rows, the id inside the crest URL. */
export function upcomingTeamIds(f: LeagueUpcomingFixture): { home: number | null; away: number | null } {
  const fromLogo = (logo: string | null) => {
    const m = logo?.match(/\/teams\/(\d+)\.png/);
    return m ? Number(m[1]) : null;
  };
  return { home: f.homeId ?? fromLogo(f.homeLogo), away: f.awayId ?? fromLogo(f.awayLogo) };
}
/**
 * Shape stored in FixtureDetailCache.detailJson — only fields that exist
 * nowhere else in the app. Team names come from Prediction and crests from
 * TeamEnrichmentCache, so neither is duplicated here; nor is score/status,
 * which is read live (see the model comment in schema.prisma).
 */
export type FixtureDetail = { venue: string | null; city: string | null; referee: string | null; round: string | null };

/**
 * A squad member, with this season's numbers across every competition when
 * they were fetched (top and mid-tier leagues only; see playerStatsWanted).
 */
export type SquadPlayer = {
  id: number;
  name: string;
  age: number | null;
  number: number | null;
  position: string | null;
  photo: string | null;
  stats?: PlayerSeasonStats | null;
};
export type PlayerSeasonStats = { appearances: number; goals: number; assists: number; minutes: number; rating: number | null };

/**
 * Whether a team's player statistics are worth fetching: clubs from the top
 * and mid-tier leagues. It is two to three extra calls per team a week, so it
 * is limited to the clubs most readers look at.
 */
export function playerStatsWanted(leagueApiId: number | null | undefined): boolean {
  const tier = LEAGUE_CATALOGUE.find((l) => l.id === leagueApiId)?.tier;
  return tier === "top" || tier === "mid";
}

/**
 * Season totals per player from /players, across every competition the
 * player appeared in. Rating is the appearance-weighted mean of the
 * per-competition ratings, so a cup cameo does not outweigh a league season.
 * Pure, so it is unit-checked.
 */
export function aggregatePlayerStats(rows: PlayerStatEntry[], teamApiId: number): Map<number, PlayerSeasonStats> {
  const out = new Map<number, PlayerSeasonStats>();
  for (const r of rows) {
    let appearances = 0, goals = 0, assists = 0, minutes = 0, ratingSum = 0, ratingApps = 0;
    for (const s of r.statistics ?? []) {
      if (s.team?.id !== teamApiId) continue;
      const apps = s.games?.appearences ?? 0;
      appearances += apps;
      goals += s.goals?.total ?? 0;
      assists += s.goals?.assists ?? 0;
      minutes += s.games?.minutes ?? 0;
      const rating = s.games?.rating ? Number(s.games.rating) : NaN;
      if (Number.isFinite(rating) && apps > 0) {
        ratingSum += rating * apps;
        ratingApps += apps;
      }
    }
    out.set(r.player.id, { appearances, goals, assists, minutes, rating: ratingApps ? Math.round((ratingSum / ratingApps) * 100) / 100 : null });
  }
  return out;
}

/** `since` is null when the record exists but its start date isn't trustworthy enough to assert — see resolveCurrentCoach. */
export type TeamCoach = { name: string; nationality: string | null; since: string | null };

/**
 * Squads and coaches change on a transfer-window timescale, so they get a
 * 7-day TTL and their own squadFetchedAt rather than riding the 3-hourly
 * team refresh. Two calls per team, and the cost scales with TEAM count, not
 * league count.
 */
const SQUAD_TTL_MS = 7 * 24 * 60 * 60_000;

/**
 * A tenure this old is treated as an unclosed record rather than a real spell.
 * Set deliberately high: Simeone has been open at Atlético since 2011 (a
 * genuine 15-year tenure), so any threshold tight enough to catch a decade-old
 * stale record would suppress real ones. Length alone is a weak signal —
 * `contradicted` below does most of the work.
 */
const IMPLAUSIBLE_TENURE_MS = 20 * 365 * 24 * 60 * 60_000;

/**
 * Picks the current coach out of everything /coachs returns for a team.
 *
 * Two rules, both learned from the live data rather than assumed:
 *
 * 1. Take the open spell (`end: null`) at THIS team with the LATEST start.
 *    Never index [0] — that returns Ljungberg for Arsenal, Xavi for Barcelona
 *    and Mihajlović for Bologna. Ordering by start date is what fixes those.
 *
 * 2. Suppress the start date when the records contradict themselves. Ordabasy
 *    has THREE simultaneously-open spells (2016, 2024, 2025) and Kairat four —
 *    api-football simply never closed the old ones. The latest is very likely
 *    the incumbent, but its date can't be asserted alongside two others that
 *    claim to be equally current, so the name is shown without a "since".
 *
 * Returns null when nothing has an open spell here (Bologna, Cagliari), which
 * the page renders as "no current coach on record" rather than guessing.
 */
export function resolveCurrentCoach(list: CoachEntry[] | null, teamApiId: number): TeamCoach | null {
  if (!list?.length) return null;

  const open = list
    .map((c) => {
      const spell = (c.career ?? [])
        .filter((k) => k.team?.id === teamApiId && !k.end && k.start)
        .sort((a, b) => (a.start! < b.start! ? 1 : -1))[0];
      return spell ? { coach: c, start: spell.start! } : null;
    })
    .filter((x): x is { coach: CoachEntry; start: string } => x !== null)
    .sort((a, b) => (a.start < b.start ? 1 : -1));

  if (open.length === 0) return null;

  const best = open[0];
  const contradicted = open.length > 1;
  const tooOld = Date.now() - new Date(best.start).getTime() > IMPLAUSIBLE_TENURE_MS;

  return {
    name: best.coach.name,
    nationality: best.coach.nationality ?? null,
    since: contradicted || tooOld ? null : best.start,
  };
}

/** Squad rows, trimmed to the listing fields and ordered by shirt number (unnumbered last). */
export function trimSquad(rows: Array<{ players: SquadEntryLike[] }> | null): SquadPlayer[] {
  const players = rows?.[0]?.players ?? [];
  return players
    .map((p) => ({
      id: p.id,
      name: p.name,
      age: p.age ?? null,
      number: p.number ?? null,
      position: p.position ?? null,
      photo: p.photo ?? null,
    }))
    .sort((a, b) => (a.number ?? 999) - (b.number ?? 999));
}
type SquadEntryLike = { id: number; name: string; age?: number | null; number?: number | null; position?: string | null; photo?: string | null };

/**
 * Teams whose squad/coach cache is older than the 7-day TTL: teams with a
 * fixture coming up first, then stalest first.
 *
 * The scoped set is every team ever predicted (~1,900), and one run refreshes
 * a slice of 25, so a full cycle takes over a week. Pure staleness order spent
 * that budget evenly on clubs nobody is about to read about while a team
 * playing this weekend waited its turn with a departed coach or last
 * season's players on its page.
 */
export async function selectStaleSquadTargets(targets: TeamTarget[]): Promise<TeamTarget[]> {
  const existing = await prisma.teamEnrichmentCache.findMany({
    where: { teamApiId: { in: targets.map((t) => t.teamApiId) } },
    select: { teamApiId: true, squadFetchedAt: true },
  });
  const byId = new Map(existing.map((r) => [r.teamApiId, r.squadFetchedAt]));
  const cutoff = Date.now() - SQUAD_TTL_MS;
  // Clubs that should carry player stats but were refreshed before stats
  // existed are due now, not at their next weekly turn. Only those clubs'
  // squads are read, and only once: after the refresh they carry `stats`.
  const wanted = targets.filter((t) => playerStatsWanted(t.leagueApiId)).map((t) => t.teamApiId);
  const withoutStats = new Set<number>();
  if (wanted.length) {
    const rows = await prisma.teamEnrichmentCache.findMany({
      where: { teamApiId: { in: wanted }, squadFetchedAt: { gte: new Date(cutoff) } },
      select: { teamApiId: true, squadJson: true },
    });
    for (const r of rows) {
      const squad = (r.squadJson as unknown as SquadPlayer[] | null) ?? [];
      if (squad.length && !squad.some((p) => p.stats !== undefined)) withoutStats.add(r.teamApiId);
    }
  }
  return targets
    .filter((t) => {
      const at = byId.get(t.teamApiId);
      return !at || at.getTime() < cutoff || withoutStats.has(t.teamApiId);
    })
    .sort(
      (a, b) =>
        Number(!a.nextKickoff) - Number(!b.nextKickoff) ||
        (byId.get(a.teamApiId)?.getTime() ?? -Infinity) - (byId.get(b.teamApiId)?.getTime() ?? -Infinity),
    );
}

/**
 * Refresh one team's squad and coach — two calls, both through the same
 * apiFetch that enforces the daily quota gate and the request throttle, so
 * this pass is budgeted exactly like every other enrichment call.
 *
 * squadFetchedAt is set whenever the calls succeed, including when the coach
 * doesn't resolve: "no current coach on record" is a real answer, the same
 * rule H2H needed for "never met". Only an outright failure of both calls
 * leaves prior data untouched.
 */
export async function refreshTeamSquad(target: TeamTarget): Promise<{ teamApiId: number; result: "ok" | "failed" | "error"; detail?: string }> {
  const now = new Date();
  try {
    const [squadRaw, coachRaw] = await Promise.all([getSquad(target.teamApiId), getCoaches(target.teamApiId)]);

    if (squadRaw == null && coachRaw == null) {
      const lastError = "No response from /players/squads or /coachs — see server logs";
      await prisma.teamEnrichmentCache.upsert({
        where: { teamApiId: target.teamApiId },
        create: { teamApiId: target.teamApiId, teamName: target.teamName, lastAttemptAt: now, lastError },
        update: { lastAttemptAt: now, lastError },
      });
      return { teamApiId: target.teamApiId, result: "failed" };
    }

    const squad = trimSquad(squadRaw);
    const coach = resolveCurrentCoach(coachRaw, target.teamApiId);

    // Season numbers for the top-players view. Best effort: a failure here
    // leaves the squad without stats rather than failing the refresh.
    if (squad.length && target.leagueApiId != null && playerStatsWanted(target.leagueApiId)) {
      try {
        const season = await resolveSeason(target.leagueApiId, currentSeasonDate(target.kickoff));
        const rows: PlayerStatEntry[] = [];
        for (let page = 1; page <= 3; page++) {
          const batch = await getTeamPlayerStats(target.teamApiId, season, page);
          if (!batch?.length) break;
          rows.push(...batch);
          if (batch.length < 20) break;
        }
        const stats = aggregatePlayerStats(rows, target.teamApiId);
        for (const p of squad) p.stats = stats.get(p.id) ?? null;
      } catch (err) {
        console.error("[enrichment] player stats failed for team", target.teamApiId, err);
      }
    }

    await prisma.teamEnrichmentCache.upsert({
      where: { teamApiId: target.teamApiId },
      create: { teamApiId: target.teamApiId, teamName: target.teamName, squadJson: squad, coachJson: coach ?? undefined, squadFetchedAt: now, lastAttemptAt: now },
      update: { squadJson: squad, coachJson: coach ?? Prisma.DbNull, squadFetchedAt: now, lastAttemptAt: now },
    });
    return { teamApiId: target.teamApiId, result: "ok", detail: `${squad.length} players, coach ${coach ? coach.name : "unresolved"}` };
  } catch (err: any) {
    const message = err?.message ?? String(err);
    await prisma.teamEnrichmentCache
      .upsert({ where: { teamApiId: target.teamApiId }, create: { teamApiId: target.teamApiId, teamName: target.teamName, lastAttemptAt: now, lastError: message }, update: { lastAttemptAt: now, lastError: message } })
      .catch(() => {});
    return { teamApiId: target.teamApiId, result: "error", detail: message };
  }
}

/** Distinct team ids referenced by PUBLISHED predictions, each paired with the most recent row's league/kickoff (for season resolution). */
export async function getScopedTeamTargets(): Promise<TeamTarget[]> {
  // Scope is every team with a prediction that still matters, not just
  // PUBLISHED ones. A fixture sitting in PENDING_REVIEW needs warm caches
  // BEFORE it is reviewed and published, and a fixture the generator is about
  // to pick up needs them before generation — refreshing only after publication
  // meant the data was always one step behind the page that renders it.
  const [rows, pending] = await Promise.all([
    prisma.prediction.findMany({
      where: {
        status: { in: ["PUBLISHED", "APPROVED", "PENDING_REVIEW"] },
        OR: [{ homeTeamApiId: { not: null } }, { awayTeamApiId: { not: null } }],
      },
      select: { homeTeamApiId: true, awayTeamApiId: true, homeTeam: true, awayTeam: true, leagueApiId: true, kickoff: true },
      orderBy: { publishedAt: "desc" },
    }),
    prisma.generationAttempt.findMany({
      where: { status: { in: ["PENDING", "FAILED"] }, kickoff: { gt: new Date() } },
      select: { homeTeam: true, awayTeam: true, leagueApiId: true, kickoff: true, matchKey: true },
    }),
  ]);

  const now = Date.now();
  const byId = new Map<number, TeamTarget>();

  const note = (apiId: number | null, name: string | null, leagueApiId: number | null, kickoff: Date | null) => {
    if (apiId == null) return;
    const existing = byId.get(apiId);
    // The soonest future kickoff wins — that is what the priority tiers read.
    const future = kickoff && kickoff.getTime() > now ? kickoff : null;
    if (!existing) {
      byId.set(apiId, { teamApiId: apiId, teamName: name, leagueApiId, kickoff, nextKickoff: future });
      return;
    }
    if (future && (!existing.nextKickoff || future < existing.nextKickoff)) {
      existing.nextKickoff = future;
      existing.kickoff = kickoff;
      existing.leagueApiId = existing.leagueApiId ?? leagueApiId;
    }
  };

  for (const r of rows) {
    note(r.homeTeamApiId, r.homeTeam, r.leagueApiId, r.kickoff);
    note(r.awayTeamApiId, r.awayTeam, r.leagueApiId, r.kickoff);
  }
  // Attempt rows carry team ids inside the matchKey ("home-away-day"), which is
  // the only place they exist on that table.
  for (const a of pending) {
    const [home, away] = a.matchKey.split("-");
    note(Number(home), a.homeTeam, a.leagueApiId, a.kickoff);
    note(Number(away), a.awayTeam, a.leagueApiId, a.kickoff);
  }

  return [...byId.values()].filter((t) => Number.isFinite(t.teamApiId));
}

/**
 * Refresh priority tiers, by how soon the team next plays.
 *
 * Pure staleness ordering treats a team playing in two hours identically to one
 * playing next Saturday, so at volume the imminent fixture waits behind a queue
 * of teams whose data nobody needs yet. Tiering by kickoff proximity fixes that
 * and — because far-off teams stop being refreshed every cycle — actually
 * reduces total api-football calls rather than adding to them.
 *
 * Team news is the field that moves fastest and matters most close to kickoff,
 * which is why Tier A is tight.
 */
export const REFRESH_TIERS = [
  { name: "A", withinHours: 24, maxAgeMs: 3 * 60 * 60_000 },
  { name: "B", withinHours: 72, maxAgeMs: 12 * 60 * 60_000 },
  { name: "C", withinHours: Infinity, maxAgeMs: 48 * 60 * 60_000 },
] as const;

export function tierFor(nextKickoff: Date | null | undefined, now: Date = new Date()): (typeof REFRESH_TIERS)[number] | null {
  // No upcoming fixture: nothing on the site is about to render this team's
  // data, so it is not refreshed at all until one appears.
  if (!nextKickoff) return null;
  const hours = (nextKickoff.getTime() - now.getTime()) / 3_600_000;
  if (hours < 0) return null;
  return REFRESH_TIERS.find((t) => hours <= t.withinHours) ?? null;
}

/**
 * Teams with no upcoming fixture of ours still have a page: its form panel and
 * recent results read the team cache. They are refreshed weekly, in whatever
 * room a run has left after the tiered teams, for as long as they had a
 * prediction in the last IDLE_TEAM_WINDOW_MS. Before this they were never
 * refreshed at all, and a club between picks showed results weeks old.
 */
export const IDLE_TEAM_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
export const IDLE_TEAM_WINDOW_MS = 60 * 24 * 60 * 60_000;

/** Whether a team with no upcoming fixture is due its weekly refresh. */
export function idleRefreshDue(target: Pick<TeamTarget, "nextKickoff" | "kickoff">, fetchedAt: Date | null | undefined, now: Date = new Date()): boolean {
  if (tierFor(target.nextKickoff, now)) return false; // tiered, handled there
  if (!target.kickoff || now.getTime() - target.kickoff.getTime() > IDLE_TEAM_WINDOW_MS) return false;
  return !fetchedAt || now.getTime() - fetchedAt.getTime() >= IDLE_TEAM_MAX_AGE_MS;
}

/**
 * Teams due a refresh, most urgent first.
 *
 * A team is due when its cache is older than its tier's tolerance; teams inside
 * tolerance are skipped entirely rather than ordered last, which is where the
 * call saving comes from. Within the due set, ordering is by tier then by
 * staleness, so the soonest kickoff is always served first.
 */
export async function orderTeamsByPriority(targets: TeamTarget[], now: Date = new Date()): Promise<TeamTarget[]> {
  const existing = await prisma.teamEnrichmentCache.findMany({
    where: { teamApiId: { in: targets.map((t) => t.teamApiId) } },
    select: { teamApiId: true, lastAttemptAt: true, fetchedAt: true },
  });
  const byId = new Map(existing.map((r) => [r.teamApiId, r]));

  const due: Array<{ target: TeamTarget; tierIndex: number; age: number }> = [];
  for (const target of targets) {
    const row = byId.get(target.teamApiId);
    const fetchedAt = row?.fetchedAt?.getTime() ?? null;
    const age = fetchedAt === null ? Infinity : now.getTime() - fetchedAt;
    const tier = tierFor(target.nextKickoff, now);
    if (!tier) {
      // After every tier, so an idle club only ever takes a slot no upcoming fixture needed.
      if (idleRefreshDue(target, row?.fetchedAt, now)) due.push({ target, tierIndex: REFRESH_TIERS.length, age });
      continue;
    }
    if (age < tier.maxAgeMs) continue;
    due.push({ target, tierIndex: REFRESH_TIERS.indexOf(tier), age });
  }

  due.sort((a, b) => a.tierIndex - b.tierIndex || b.age - a.age);
  return due.map((d) => d.target);
}

/** Distinct league ids referenced by PUBLISHED predictions, each paired with the most recent row's kickoff (for season resolution). */
export async function getScopedLeagueTargets(opts: { includeQueuedEarly?: boolean } = {}): Promise<LeagueTarget[]> {
  const rows = await prisma.prediction.findMany({
    where: { status: "PUBLISHED", leagueApiId: { not: null } },
    select: { leagueApiId: true, kickoff: true },
    orderBy: { publishedAt: "desc" },
  });
  const byId = new Map<number, LeagueTarget>();
  for (const r of rows) {
    if (!byId.has(r.leagueApiId!)) byId.set(r.leagueApiId!, { leagueApiId: r.leagueApiId!, kickoff: r.kickoff });
  }
  // Leagues with a queued (not yet generated) fixture in the next 7 days.
  // Without this, a competition new to the engine never had standings cached,
  // so the cache-only early lane could neither see its table nor evaluate the
  // selective strongest-clubs gate, and its fixtures were deferred until the
  // ordinary 48h window. This does NOT add provider calls: the league workload
  // refreshes a fixed `limit` of the stalest targets per run (orderLeaguesByStaleness
  // has no freshness skip), so a wider scope only changes the rotation.
  // Opt-in, standings workload only: player-stats has a TTL skip, so a wider
  // scope there WOULD add calls.
  if (!opts.includeQueuedEarly) return [...byId.values()];
  const queued = await prisma.generationAttempt.findMany({
    where: { status: { in: ["PENDING", "FAILED"] }, leagueApiId: { not: null }, kickoff: { gt: new Date(), lte: new Date(Date.now() + 7 * 24 * 60 * 60_000) } },
    select: { leagueApiId: true, kickoff: true },
    orderBy: { kickoff: "asc" },
  });
  for (const q of queued) {
    if (!byId.has(q.leagueApiId!)) byId.set(q.leagueApiId!, { leagueApiId: q.leagueApiId!, kickoff: q.kickoff });
  }
  return [...byId.values()];
}

/**
 * Distinct fixtures referenced by PUBLISHED predictions, keyed by matchKey —
 * the same identity /predictions/match/[slug] resolves against, so everything
 * this returns backs a page a reader can actually reach. Rows missing a team
 * id or kickoff have no matchKey and are skipped (see matchKey's comment).
 */
export async function getScopedFixtureTargets(): Promise<FixtureTarget[]> {
  const rows = await prisma.prediction.findMany({
    where: { status: "PUBLISHED", homeTeamApiId: { not: null }, awayTeamApiId: { not: null }, kickoff: { not: null } },
    select: { homeTeamApiId: true, awayTeamApiId: true, kickoff: true },
    orderBy: { publishedAt: "desc" },
  });
  const byKey = new Map<string, FixtureTarget>();
  for (const r of rows) {
    const key = matchKey(r);
    if (!key || byKey.has(key)) continue;
    byKey.set(key, {
      matchKey: key,
      homeTeamApiId: r.homeTeamApiId!,
      awayTeamApiId: r.awayTeamApiId!,
      kickoffDay: kickoffDay(r.kickoff!),
    });
  }
  return [...byKey.values()];
}

/**
 * Refresh every target falling on one UTC day with a SINGLE api-football call.
 *
 * /fixtures?date= returns that day's whole slate, so one call covers all of
 * that day's targets no matter how many there are — the reason this refresh is
 * batched by date rather than run per fixture like the team/league ones. A
 * per-fixture lookup would cost one call each and there's no endpoint that
 * takes our identity (two team ids + a day) directly anyway.
 *
 * Same write invariants as refreshTeamCache: fetchedAt and detailJson are only
 * touched on a real hit. A target the slate doesn't contain (wrong day, or a
 * team id that no longer resolves) records lastError and keeps whatever was
 * cached before.
 */
export async function refreshFixtureDetailsForDay(
  day: string,
  targets: FixtureTarget[],
): Promise<{ matchKey: string; result: "ok" | "failed" | "error"; detail?: string }[]> {
  const now = new Date();
  const results: { matchKey: string; result: "ok" | "failed" | "error"; detail?: string }[] = [];

  let slate: FixtureRow[] | null = null;
  let fetchError: string | null = null;
  try {
    slate = await getFixturesByDate(day);
  } catch (err: any) {
    fetchError = err?.message ?? String(err);
  }

  for (const t of targets) {
    const base = { matchKey: t.matchKey, homeTeamApiId: t.homeTeamApiId, awayTeamApiId: t.awayTeamApiId, kickoffDay: t.kickoffDay };
    const found = slate?.find((f) => f.teams.home.id === t.homeTeamApiId && f.teams.away.id === t.awayTeamApiId) ?? null;

    if (!found) {
      const lastError = fetchError ?? (slate ? "Fixture not present in that day's api-football slate" : "No slate returned — see server logs for the underlying api-football error");
      await prisma.fixtureDetailCache
        .upsert({ where: { matchKey: t.matchKey }, create: { ...base, lastAttemptAt: now, lastError }, update: { lastAttemptAt: now, lastError } })
        .catch(() => {});
      results.push({ matchKey: t.matchKey, result: fetchError ? "error" : "failed", detail: fetchError ?? undefined });
      continue;
    }

    const detail: FixtureDetail = {
      venue: found.fixture.venue?.name ?? null,
      city: found.fixture.venue?.city ?? null,
      referee: found.fixture.referee ?? null,
      round: found.league.round ?? null,
    };
    await prisma.$transaction([
      prisma.fixtureDetailCache.upsert({
        where: { matchKey: t.matchKey },
        create: { ...base, fixtureApiId: found.fixture.id, detailJson: detail, fetchedAt: now, lastAttemptAt: now, lastError: null },
        update: { fixtureApiId: found.fixture.id, fetchedAt: now, lastAttemptAt: now, lastError: null },
      }),
      // Merge only the detail fields; preserve independently cached lineups.
      prisma.$executeRaw`UPDATE "FixtureDetailCache" SET "detailJson"=COALESCE("detailJson",'{}'::jsonb) || ${JSON.stringify(detail)}::jsonb WHERE "matchKey"=${t.matchKey}`,
    ]);
    results.push({ matchKey: t.matchKey, result: "ok" });
  }

  // Status and half-time/full-time scores from the same slate — no extra call.
  // After the detail rows above so each target's fixtureApiId is already set.
  if (slate?.length) {
    const ids = new Set(targets.map((t) => slate!.find((f) => f.teams.home.id === t.homeTeamApiId && f.teams.away.id === t.awayTeamApiId)?.fixture.id).filter(Boolean));
    await captureFixtureResults(slate.filter((f) => ids.has(f.fixture.id)), now);
  }

  return results;
}

/**
 * Distinct team PAIRS referenced by PUBLISHED predictions, keyed by
 * h2hPairKey. `latestKickoff` is the most recent kickoff we hold for the pair
 * — what makes staleness decidable without spending a call (see
 * selectStaleH2HTargets).
 */
export async function getScopedH2HTargets(): Promise<H2HTarget[]> {
  const rows = await prisma.prediction.findMany({
    where: { status: "PUBLISHED", homeTeamApiId: { not: null }, awayTeamApiId: { not: null } },
    select: { homeTeamApiId: true, awayTeamApiId: true, kickoff: true },
  });
  const byPair = new Map<string, H2HTarget>();
  for (const r of rows) {
    const pairKey = h2hPairKey(r.homeTeamApiId, r.awayTeamApiId);
    if (!pairKey) continue;
    const [lo, hi] = pairKey.split("-").map(Number);
    const existing = byPair.get(pairKey);
    if (!existing) {
      byPair.set(pairKey, { pairKey, teamAApiId: lo, teamBApiId: hi, latestKickoff: r.kickoff });
    } else if (r.kickoff && (!existing.latestKickoff || r.kickoff > existing.latestKickoff)) {
      existing.latestKickoff = r.kickoff;
    }
  }
  return [...byPair.values()];
}

/**
 * The targets actually worth spending a call on, newest-need first.
 *
 * A head-to-head record only changes when the two teams play each other again,
 * so a pair whose cache was fetched AFTER the latest kickoff we hold for it is
 * already current and is skipped entirely — this is what keeps the H2H pass
 * from re-fetching the same unchanged records every cycle. Never-fetched pairs
 * come first, then those whose latest meeting post-dates their cache.
 */
export async function selectStaleH2HTargets(targets: H2HTarget[]): Promise<H2HTarget[]> {
  const existing = await prisma.h2HCache.findMany({
    where: { pairKey: { in: targets.map((t) => t.pairKey) } },
    select: { pairKey: true, fetchedAt: true, lastAttemptAt: true },
  });
  const byKey = new Map(existing.map((r) => [r.pairKey, r]));

  return targets
    .filter((t) => {
      const row = byKey.get(t.pairKey);
      if (!row?.fetchedAt) return true; // never successfully fetched
      return t.latestKickoff != null && t.latestKickoff > row.fetchedAt;
    })
    .sort((a, b) => {
      const aAt = byKey.get(a.pairKey)?.lastAttemptAt?.getTime() ?? -Infinity;
      const bAt = byKey.get(b.pairKey)?.lastAttemptAt?.getTime() ?? -Infinity;
      return aAt - bAt;
    });
}

/**
 * Refresh one pair's head-to-head. Costs a single api-football call.
 *
 * Same write invariants as the other refreshes, with one difference worth
 * naming: an EMPTY meeting list is a success, not a failure. "These two have
 * never met" is a real answer the page needs to distinguish from "not fetched
 * yet", so it sets fetchedAt with an empty array. Only a null response — the
 * call itself failing — is treated as a failure that leaves prior data alone.
 */
export async function refreshH2HCache(target: H2HTarget): Promise<{ pairKey: string; result: "ok" | "failed" | "error"; meetings?: number; detail?: string }> {
  const now = new Date();
  const base = { pairKey: target.pairKey, teamAApiId: target.teamAApiId, teamBApiId: target.teamBApiId };
  try {
    const raw = await getHeadToHead(target.teamAApiId, target.teamBApiId, H2H_FETCH_LAST);

    // Refused by our own daily budget gate: nothing was learned, so nothing is
    // recorded (same rule as refreshOddsCache, ODDS_BUDGET_REFUSED).
    if (raw == null && !(await hasBudget())) return { pairKey: target.pairKey, result: "failed", detail: ODDS_BUDGET_REFUSED };
    if (raw == null) {
      const lastError = "No response — see server logs for the underlying api-football error";
      await prisma.h2HCache.upsert({
        where: { pairKey: target.pairKey },
        create: { ...base, lastAttemptAt: now, lastError },
        update: { lastAttemptAt: now, lastError },
      });
      return { pairKey: target.pairKey, result: "failed" };
    }

    const meetings = trimH2H(raw);
    await prisma.h2HCache.upsert({
      where: { pairKey: target.pairKey },
      create: { ...base, meetingsJson: meetings, fetchedAt: now, lastAttemptAt: now, lastError: null },
      update: { meetingsJson: meetings, fetchedAt: now, lastAttemptAt: now, lastError: null },
    });
    return { pairKey: target.pairKey, result: "ok", meetings: meetings.length };
  } catch (err: any) {
    const message = err?.message ?? String(err);
    await prisma.h2HCache
      .upsert({ where: { pairKey: target.pairKey }, create: { ...base, lastAttemptAt: now, lastError: message }, update: { lastAttemptAt: now, lastError: message } })
      .catch(() => {});
    return { pairKey: target.pairKey, result: "error", detail: message };
  }
}

function trimStatistics(statistics: any): TeamStatsSummary | null {
  if (!statistics) return null;
  return {
    played: statistics.fixtures?.played?.total ?? null,
    win: statistics.fixtures?.wins?.total ?? null,
    draw: statistics.fixtures?.draws?.total ?? null,
    loss: statistics.fixtures?.loses?.total ?? null,
    goalsFor: statistics.goals?.for?.total?.total ?? null,
    goalsAgainst: statistics.goals?.against?.total?.total ?? null,
  };
}

function trimLastFixtures(teamApiId: number, fixtures: FixtureRow[] | null): TeamFixtureSummary[] | null {
  if (!fixtures?.length) return null;
  return fixtures.map((f) => {
    const isHome = f.teams.home.id === teamApiId;
    const own = isHome ? f.goals.home : f.goals.away;
    const opp = isHome ? f.goals.away : f.goals.home;
    const result = own == null || opp == null ? "?" : own > opp ? "W" : own < opp ? "L" : "D";
    return {
      opponent: isHome ? f.teams.away.name : f.teams.home.name,
      result,
      date: f.fixture.date,
      venue: isHome ? "home" : "away",
      goalsFor: own ?? null,
      goalsAgainst: opp ?? null,
    };
  });
}

/**
 * Refresh one team's cache row. On any usable data, sets fetchedAt + the data
 * columns. On nothing usable (incl. today's expected free-plan rejection),
 * only lastAttemptAt/lastError are written — fetchedAt and prior data columns
 * are left untouched so a transient failure can't blank out a previously-good
 * cache entry.
 */
export async function refreshTeamCache(target: TeamTarget): Promise<{ teamApiId: number; result: "ok" | "failed" | "error"; detail?: string }> {
  const now = new Date();
  try {
    const season = target.leagueApiId ? await resolveSeason(target.leagueApiId, currentSeasonDate(target.kickoff)) : new Date().getFullYear();

    const [teamInfo, context] = await Promise.all([
      getTeamById(target.teamApiId),
      target.leagueApiId ? getTeamContext(target.teamApiId, target.leagueApiId, season) : Promise.resolve(null),
    ]);

    const form = typeof context?.statistics === "object" && context.statistics ? ((context.statistics as any).form ?? null) : null;
    const statsJson = trimStatistics(context?.statistics);
    const lastFixtures = trimLastFixtures(target.teamApiId, context?.lastFixtures ?? null);
    // The same projection the AI prompt is built from. /injuries was already
    // being fetched by getTeamContext above and discarded — this is where it
    // stops being discarded, at no extra api-football cost.
    //
    // statsJson/lastFixtures/form are still written beside it: the team and
    // league pages read those today, and rewriting every reader is not what
    // this change is for. New readers prefer teamDigestJson.
    const teamDigest = context
      ? buildTeamDigest({
          name: target.teamName ?? String(target.teamApiId),
          apiId: target.teamApiId,
          statistics: context.statistics,
          injuries: context.injuries,
          lastFixtures: context.lastFixtures ?? null,
          // Standings are a league-level fetch, not part of this refresh — see
          // the column comment in schema.prisma. Readers merge rank/points from
          // LeagueEnrichmentCache.
          standingsRow: null,
        })
      : null;
    // Venue rides along on the /teams response that already produced the crest.
    // Written as explicit nulls when absent so a club that loses its venue
    // upstream doesn't keep showing a stale stadium.
    const venueFields = {
      venueName: teamInfo?.venue?.name ?? null,
      venueCity: teamInfo?.venue?.city ?? null,
      venueAddress: teamInfo?.venue?.address ?? null,
      venueCapacity: teamInfo?.venue?.capacity ?? null,
    };
    const succeeded = !!teamInfo || !!statsJson || !!lastFixtures || !!form;

    if (!succeeded) {
      await prisma.teamEnrichmentCache.upsert({
        where: { teamApiId: target.teamApiId },
        create: { teamApiId: target.teamApiId, teamName: target.teamName, leagueApiId: target.leagueApiId, lastAttemptAt: now, lastError: "No data returned — see server logs for the underlying api-football error" },
        update: { lastAttemptAt: now, lastError: "No data returned — see server logs for the underlying api-football error" },
      });
      return { teamApiId: target.teamApiId, result: "failed" };
    }

    await prisma.teamEnrichmentCache.upsert({
      where: { teamApiId: target.teamApiId },
      create: {
        teamApiId: target.teamApiId, teamName: target.teamName, leagueApiId: target.leagueApiId, season,
        crestUrl: teamInfo?.logo ?? null, ...venueFields, form, statsJson: statsJson ?? undefined, lastFixtures: lastFixtures ?? undefined,
        teamDigestJson: (teamDigest as unknown as Prisma.InputJsonValue) ?? undefined,
        fetchedAt: now, lastAttemptAt: now, lastError: null,
      },
      update: {
        teamName: target.teamName, leagueApiId: target.leagueApiId, season,
        crestUrl: teamInfo?.logo ?? null, ...venueFields, form, statsJson: statsJson ?? undefined, lastFixtures: lastFixtures ?? undefined,
        teamDigestJson: (teamDigest as unknown as Prisma.InputJsonValue) ?? undefined,
        fetchedAt: now, lastAttemptAt: now, lastError: null,
      },
    });
    return { teamApiId: target.teamApiId, result: "ok" };
  } catch (err: any) {
    const message = err?.message ?? String(err);
    await prisma.teamEnrichmentCache
      .upsert({
        where: { teamApiId: target.teamApiId },
        create: { teamApiId: target.teamApiId, teamName: target.teamName, leagueApiId: target.leagueApiId, lastAttemptAt: now, lastError: message },
        update: { lastAttemptAt: now, lastError: message },
      })
      .catch(() => {});
    return { teamApiId: target.teamApiId, result: "error", detail: message };
  }
}

/** One row of a league leaderboard, trimmed from the very large raw player payload to what a table shows. */
export type LeaguePlayerStat = {
  playerId: number;
  name: string;
  photo: string | null;
  teamId: number;
  teamName: string;
  teamLogo: string | null;
  /** The metric this leaderboard ranks by — goals, assists or yellow cards depending on the column it's stored in. */
  value: number;
  /** Carried on the cards board only, from the same payload — a second call for red-card leaders would buy nothing new. */
  redCards?: number;
  appearances: number | null;
  minutes: number | null;
};

/** How many rows of each leaderboard are kept. Beyond this is a full stats page, not a league-page section. */
const PLAYER_STAT_ROWS = 10;

/**
 * Trims a /players/top* response, dropping every entry whose metric is zero.
 *
 * That filter is doing real work, not tidying. Two observed cases produce
 * zero-valued rows that would otherwise render as a leaderboard:
 *   - Smaller leagues can return a degenerate current-season response — the
 *     Kazakh Premier League returns the same three players with goals=0 and
 *     yellow=0 for BOTH boards, despite its standings correctly showing 22
 *     matches played.
 *   - Early in a season the API pads the list; La Liga after one matchday
 *     returns twenty "top scorers" who are all on a single goal.
 * A leaderboard entry with none of the thing it ranks by is noise, so the
 * honest rendering of that response is an empty board, which the page reports
 * as "not available yet" rather than as data.
 */
export function trimPlayerStats(rows: PlayerStatEntry[] | null, metric: "goals" | "assists" | "yellow"): LeaguePlayerStat[] {
  if (!rows?.length) return [];
  return rows
    .map((r) => {
      const s = r.statistics?.[0];
      if (!s) return null;
      const value = metric === "goals" ? s.goals?.total : metric === "assists" ? s.goals?.assists : s.cards?.yellow;
      return {
        playerId: r.player.id,
        name: r.player.name,
        photo: r.player.photo ?? null,
        teamId: s.team.id,
        teamName: s.team.name,
        teamLogo: s.team.logo ?? null,
        value: value ?? 0,
        ...(metric === "yellow" ? { redCards: s.cards?.red ?? 0 } : {}),
        appearances: s.games?.appearences ?? null,
        minutes: s.games?.minutes ?? null,
      };
    })
    .filter((r): r is LeaguePlayerStat => r !== null && r.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, PLAYER_STAT_ROWS);
}

/**
 * Player stats are refreshed at most this often, against the 3-hourly cadence
 * the rest of the enrichment runs at. They only change when matches are
 * played, so re-fetching three leaderboards per league every cycle would spend
 * ~128 calls a day to mostly rewrite identical rows.
 */
const PLAYER_STATS_TTL_MS = 12 * 60 * 60_000;

/** Leagues whose player leaderboards are stale enough to be worth three calls, stalest first. */
export async function selectStalePlayerStatLeagues(targets: LeagueTarget[]): Promise<LeagueTarget[]> {
  targets = targets.filter((target) => cupSupports(target.leagueApiId, "playerStats"));
  const existing = await prisma.leagueEnrichmentCache.findMany({
    where: { leagueApiId: { in: targets.map((t) => t.leagueApiId) } },
    select: { leagueApiId: true, playersFetchedAt: true },
  });
  const byId = new Map(existing.map((r) => [r.leagueApiId, r.playersFetchedAt]));
  const cutoff = Date.now() - PLAYER_STATS_TTL_MS;
  return targets
    .filter((t) => {
      const at = byId.get(t.leagueApiId);
      return !at || at.getTime() < cutoff;
    })
    .sort((a, b) => (byId.get(a.leagueApiId)?.getTime() ?? -Infinity) - (byId.get(b.leagueApiId)?.getTime() ?? -Infinity));
}

/**
 * Refresh one league's leaderboards — three calls (scorers, assists, yellow
 * cards; see getTopYellowCards on why red is not a fourth).
 *
 * `playersFetchedAt` is set whenever the calls SUCCEED, including when every
 * board trims to empty: "this season has no player stats yet" is a real
 * answer the page needs to distinguish from "never fetched", the same rule
 * H2H needed for "these two have never met". Only an outright API failure
 * (all three null) leaves it untouched so prior boards survive.
 */
export async function refreshLeaguePlayerStats(
  target: LeagueTarget,
): Promise<{ leagueApiId: number; result: "ok" | "failed" | "error"; counts?: string; detail?: string }> {
  const now = new Date();
  try {
    const season = await resolveSeason(target.leagueApiId, currentSeasonDate(target.kickoff));
    const [scorersRaw, assistsRaw, cardsRaw] = await Promise.all([
      getTopScorers(target.leagueApiId, season),
      getTopAssists(target.leagueApiId, season),
      getTopYellowCards(target.leagueApiId, season),
    ]);

    if (scorersRaw == null && assistsRaw == null && cardsRaw == null) {
      const lastError = "No response from any /players/top* endpoint — see server logs";
      await prisma.leagueEnrichmentCache.upsert({
        where: { leagueApiId: target.leagueApiId },
        create: { leagueApiId: target.leagueApiId, season, lastAttemptAt: now, lastError },
        update: { lastAttemptAt: now, lastError },
      });
      return { leagueApiId: target.leagueApiId, result: "failed" };
    }

    const scorers = trimPlayerStats(scorersRaw, "goals");
    const assists = trimPlayerStats(assistsRaw, "assists");
    const cards = trimPlayerStats(cardsRaw, "yellow");

    await prisma.leagueEnrichmentCache.upsert({
      where: { leagueApiId: target.leagueApiId },
      create: { leagueApiId: target.leagueApiId, season, topScorersJson: scorers, topAssistsJson: assists, topCardsJson: cards, playersFetchedAt: now, lastAttemptAt: now },
      update: { season, topScorersJson: scorers, topAssistsJson: assists, topCardsJson: cards, playersFetchedAt: now, lastAttemptAt: now },
    });
    return { leagueApiId: target.leagueApiId, result: "ok", counts: `${scorers.length}s/${assists.length}a/${cards.length}c` };
  } catch (err: any) {
    const message = err?.message ?? String(err);
    await prisma.leagueEnrichmentCache
      .upsert({ where: { leagueApiId: target.leagueApiId }, create: { leagueApiId: target.leagueApiId, lastAttemptAt: now, lastError: message }, update: { lastAttemptAt: now, lastError: message } })
      .catch(() => {});
    return { leagueApiId: target.leagueApiId, result: "error", detail: message };
  }
}

function splitOf(split: StandingsSplit | undefined): LeagueStandingSplit | null {
  if (!split) return null;
  return {
    played: split.played,
    win: split.win,
    draw: split.draw,
    loss: split.lose,
    goalsFor: split.goals.for,
    goalsAgainst: split.goals.against,
  };
}

function trimStandings(standings: StandingsEntry[] | null): LeagueStandingRow[] | null {
  if (!standings?.length) return null;
  return standings.map((s) => ({
    rank: s.rank,
    teamId: s.team.id,
    teamName: s.team.name,
    teamLogo: s.team.logo ?? null,
    points: s.points,
    played: s.all.played,
    win: s.all.win,
    draw: s.all.draw,
    loss: s.all.lose,
    goalsFor: s.all.goals.for,
    goalsAgainst: s.all.goals.against,
    form: s.form ?? null,
    home: splitOf(s.home),
    away: splitOf(s.away),
    zone: s.description?.trim() || null,
  }));
}

function trimUpcoming(fixtures: FixtureRow[] | null): LeagueUpcomingFixture[] | null {
  if (!fixtures?.length) return null;
  return fixtures
    .filter((f) => f.fixture.status.short === "NS")
    // The whole fortnight, not the first few: team pages read this for each
    // club's next match, and a cut at 8 dropped most of a 10-game matchday.
    // The league page shows the first few itself.
    .slice(0, 40)
    .map((f) => ({
      id: f.fixture.id,
      date: f.fixture.date,
      homeTeam: f.teams.home.name,
      awayTeam: f.teams.away.name,
      homeId: f.teams.home.id,
      awayId: f.teams.away.id,
      homeLogo: f.teams.home.logo ?? null,
      awayLogo: f.teams.away.logo ?? null,
    }));
}

/**
 * The date to resolve a league's season by when refreshing what a page shows
 * NOW: today, or the target's kickoff when that is still ahead.
 *
 * Never a past kickoff. Targets carry the kickoff of some earlier prediction in
 * the league, and an old one resolved to last season: the Premier League cache
 * held the finished 2025/26 table (38 played) and a stale fixture list into
 * October 2026, and the AI was reading that table when writing predictions.
 */
export function currentSeasonDate(kickoff: Date | null | undefined, now: Date = new Date()): Date {
  return kickoff && kickoff.getTime() > now.getTime() ? kickoff : now;
}

/** Same shape/invariants as refreshTeamCache — see its comment. */
export async function refreshLeagueCache(target: LeagueTarget): Promise<{ leagueApiId: number; result: "ok" | "failed" | "error"; detail?: string }> {
  const now = new Date();
  try {
    const season = await resolveSeason(target.leagueApiId, currentSeasonDate(target.kickoff));
    const today = new Date().toISOString().slice(0, 10);
    const to = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const [standingsRaw, fixturesRaw] = await Promise.all([
      cupSupports(target.leagueApiId, "standings") ? getStandings(target.leagueApiId, season) : Promise.resolve(null),
      getFixturesByLeague(target.leagueApiId, season, today, to),
    ]);

    const standingsJson = trimStandings(standingsRaw);
    // A successful fetch with nothing in the next fortnight (an international
    // break) is written as an empty list. Leaving the old list in place kept
    // already-played fixtures on the page as "upcoming".
    const upcomingJson = fixturesRaw ? trimUpcoming(fixturesRaw) ?? [] : null;
    const succeeded = !!standingsJson || !!upcomingJson;

    if (!succeeded) {
      await prisma.leagueEnrichmentCache.upsert({
        where: { leagueApiId: target.leagueApiId },
        create: { leagueApiId: target.leagueApiId, lastAttemptAt: now, lastError: "No data returned — see server logs for the underlying api-football error" },
        update: { lastAttemptAt: now, lastError: "No data returned — see server logs for the underlying api-football error" },
      });
      return { leagueApiId: target.leagueApiId, result: "failed" };
    }

    await prisma.leagueEnrichmentCache.upsert({
      where: { leagueApiId: target.leagueApiId },
      create: { leagueApiId: target.leagueApiId, season, standingsJson: standingsJson ?? undefined, upcomingJson: upcomingJson ?? undefined, fetchedAt: now, lastAttemptAt: now, lastError: null },
      update: { season, standingsJson: standingsJson ?? undefined, upcomingJson: upcomingJson ?? undefined, fetchedAt: now, lastAttemptAt: now, lastError: null },
    });
    return { leagueApiId: target.leagueApiId, result: "ok" };
  } catch (err: any) {
    const message = err?.message ?? String(err);
    await prisma.leagueEnrichmentCache
      .upsert({
        where: { leagueApiId: target.leagueApiId },
        create: { leagueApiId: target.leagueApiId, lastAttemptAt: now, lastError: message },
        update: { lastAttemptAt: now, lastError: message },
      })
      .catch(() => {});
    return { leagueApiId: target.leagueApiId, result: "error", detail: message };
  }
}

/** Orders scoped targets so never-attempted ids come first, then the stalest lastAttemptAt — round-robins across cycles if the scoped set ever exceeds one run's slice. */
export async function orderTeamsByStaleness(targets: TeamTarget[]): Promise<TeamTarget[]> {
  const existing = await prisma.teamEnrichmentCache.findMany({
    where: { teamApiId: { in: targets.map((t) => t.teamApiId) } },
    select: { teamApiId: true, lastAttemptAt: true },
  });
  const attemptMap = new Map(existing.map((r) => [r.teamApiId, r.lastAttemptAt?.getTime() ?? -Infinity]));
  return [...targets].sort((a, b) => (attemptMap.get(a.teamApiId) ?? -Infinity) - (attemptMap.get(b.teamApiId) ?? -Infinity));
}

/**
 * Groups fixture targets into per-day batches (the unit one api-football call
 * covers) and orders the batches never-attempted first, then stalest — same
 * round-robin intent as the team/league orderings, but the cost being spread
 * is one call per DAY rather than per item, so a day's batch is never split.
 * A day's staleness is that of its stalest member.
 */
export async function orderFixtureDaysByStaleness(targets: FixtureTarget[]): Promise<{ day: string; targets: FixtureTarget[] }[]> {
  const existing = await prisma.fixtureDetailCache.findMany({
    where: { matchKey: { in: targets.map((t) => t.matchKey) } },
    select: { matchKey: true, lastAttemptAt: true },
  });
  const attemptMap = new Map(existing.map((r) => [r.matchKey, r.lastAttemptAt?.getTime() ?? -Infinity]));

  const byDay = new Map<string, FixtureTarget[]>();
  for (const t of targets) {
    if (!byDay.has(t.kickoffDay)) byDay.set(t.kickoffDay, []);
    byDay.get(t.kickoffDay)!.push(t);
  }

  return [...byDay.entries()]
    .map(([day, dayTargets]) => ({
      day,
      targets: dayTargets,
      staleness: Math.min(...dayTargets.map((t) => attemptMap.get(t.matchKey) ?? -Infinity)),
    }))
    .sort((a, b) => a.staleness - b.staleness)
    .map(({ day, targets: dayTargets }) => ({ day, targets: dayTargets }));
}

export async function orderLeaguesByStaleness(targets: LeagueTarget[]): Promise<LeagueTarget[]> {
  const existing = await prisma.leagueEnrichmentCache.findMany({
    where: { leagueApiId: { in: targets.map((t) => t.leagueApiId) } },
    select: { leagueApiId: true, lastAttemptAt: true },
  });
  const attemptMap = new Map(existing.map((r) => [r.leagueApiId, r.lastAttemptAt?.getTime() ?? -Infinity]));
  return [...targets].sort((a, b) => (attemptMap.get(a.leagueApiId) ?? -Infinity) - (attemptMap.get(b.leagueApiId) ?? -Infinity));
}

// ---------------------------------------------------------------------------
// Bookmaker odds (FixtureOddsCache) — backs Bet of the Day.
// ---------------------------------------------------------------------------

export type OddsTarget = {
  matchKey: string;
  fixtureApiId: number;
  kickoff: Date;
  /**
   * "published" = a live pick a reader can see, so its price is re-checked
   * hourly near kickoff. "candidate" = an un-generated fixture priced once, so
   * price-first Bet of the Day targeting can decide whether it is worth
   * generating a bolder pick for. The distinction is what keeps the widened
   * scope cheap: candidates outnumber published picks and none of their prices
   * are ever shown to anyone.
   */
  kind: "published" | "candidate";
  /**
   * A TEAM_TOTAL pick (published, or pending review awaiting its price) rides
   * on this fixture. Its exact line must be in the cache before the publish
   * guard can judge it, so a cache row trimmed before team-total lines were
   * retained is due a refetch even beyond the near-kickoff window.
   */
  needsTeamTotal?: boolean;
};

/**
 * Fixtures eligible for an odds refresh: TODAY's published predictions only,
 * still ahead of kickoff, whose fixture id FixtureDetailCache has already
 * resolved.
 *
 * Three deliberate narrowings, each one saving calls:
 *
 *   - Today only. Bet of the Day is a daily slot, so odds for a fixture three
 *     days out buy nothing, and the research measured coverage cratering past
 *     7 days anyway (13% hit rate) — those calls would mostly return nothing.
 *   - Not yet kicked off. A price for a match in progress is not actionable
 *     and settlement, not odds, is what a finished fixture needs.
 *   - Requires a cached fixtureApiId. /odds takes api-football's fixture id and
 *     nothing else; FixtureDetailCache already resolves that id from the day's
 *     slate, so reading it here keeps this workload at ONE call per fixture.
 *     A fixture the detail refresh hasn't reached yet is simply skipped — it
 *     will be eligible on the next cycle, which is cheaper than resolving the
 *     same id twice.
 */
export async function getScopedOddsTargets(now: Date = new Date()): Promise<OddsTarget[]> {
  const published = await getPublishedOddsTargets(now);
  const candidates = await getCandidateOddsTargets(now);
  // A fixture that is both published and still queued is a published target —
  // the stricter refresh cadence wins, and it must not be priced twice.
  const seen = new Set(published.map((t) => t.matchKey));
  return [...published, ...candidates.filter((c) => !seen.has(c.matchKey))];
}

/**
 * Un-generated fixtures in the generation window, for price-first Bet of the
 * Day targeting.
 *
 * Read straight off the GenerationAttempt ledger, which already carries
 * api-football's `fixtureApiId` — so unlike the published targets below, these
 * need no FixtureDetailCache lookup at all.
 *
 * Horizon is capped at ODDS_CANDIDATE_HORIZON_MS rather than following the
 * ledger, because pricing a fixture the research says has a 13% chance of
 * carrying odds is quota spent to re-confirm an empty response.
 *
 * Measured cost before this was added: a mean of 42.5 and a peak of 88 ranked-
 * league candidates entering the ledger per day, each priced ONCE (see
 * selectStaleOddsTargets) — about 1% of the 7,500/day ceiling.
 */
export const ODDS_CANDIDATE_HORIZON_MS = 72 * 60 * 60 * 1000;

export async function getCandidateOddsTargets(now: Date = new Date()): Promise<OddsTarget[]> {
  // Fixtures that already carry a dedicated paid-tier pick are done: at most
  // one is ever persisted per fixture, so there is nothing left for a fresher
  // quote to change. This is the "terminal dedicated-pass verdict" half of the
  // scope rule; the other half is simply kickoff, bounded by the horizon below.
  //
  // A fixture the pass REJECTED is deliberately not terminal — prices move,
  // and a rejection at 40 hours out says nothing about the market at 4. The
  // failed-fetch back-off (ODDS_FAILED_RETRY_MS) is what stops that costing
  // repeated calls on fixtures the books never price.
  //
  // NOTE the ordering dependency this now carries. The VIP/PREMIUM pass targets
  // fixtures that are ALREADY priced, so this workload is what feeds it: a
  // fixture never warmed here can never become a target. MARKET_CONFIRMED stays
  // in the list for the three rows that still carry it, though its pass is
  // retired.
  const confirmed = await prisma.prediction.findMany({
    where: {
      provenance: { in: [...DEDICATED_PAID_PROVENANCES] },
      kickoff: { gt: now },
    },
    select: { homeTeamApiId: true, awayTeamApiId: true, kickoff: true },
  });
  const settledKeys = new Set(confirmed.map((c) => matchKey(c)).filter((k): k is string => k !== null));

  const rows = await prisma.generationAttempt.findMany({
    where: {
      // PENDING alone was a race: ordinary generation flips the ledger row to
      // SUCCEEDED as soon as it writes its prediction, which happens BEFORE
      // the dedicated Market-Confirmed pass evaluates that fixture. Pricing
      // therefore stopped exactly when the gate was about to need it, and the
      // pass would see a quote already past its 2h freshness bar.
      status: { in: ["PENDING", "SUCCEEDED"] },
      kickoff: { gt: now, lte: new Date(now.getTime() + ODDS_CANDIDATE_HORIZON_MS) },
      fixtureApiId: { not: null },
      leagueApiId: { not: null },
    },
    select: { matchKey: true, fixtureApiId: true, leagueApiId: true, kickoff: true },
  });
  return rows
    // Only leagues the editorial ordering ranks can ever win the slot, so
    // pricing anything else would buy a number nothing reads.
    .filter((r) => leaguePriorityRank(r.leagueApiId) < LEAGUE_PRIORITY_ORDER.length && cupSupports(r.leagueApiId, "odds"))
    .filter((r) => !settledKeys.has(r.matchKey))
    .map((r) => ({ matchKey: r.matchKey, fixtureApiId: r.fixtureApiId!, kickoff: r.kickoff, kind: "candidate" as const }));
}

/**
 * How far ahead a PUBLISHED pick is priced.
 *
 * WAS "today", VIA lagosTodayBounds, AND THAT WAS THE WHOLE BUG. A pick
 * published for tomorrow was out of scope until the Lagos day rolled over, so
 * it could not be priced before then — and the other half of the scope
 * (getCandidateOddsTargets) only sees UN-GENERATED ledger rows, of which there
 * are normally zero because ordinary generation drains the ledger. Between
 * them, a published pick kicking off in 24-72h was reachable by neither.
 *
 * Measured at the time this changed: of 192 fixtures in the next 72h, 45 had
 * any odds row and 25 were fresh — and every fresh one kicked off the same day.
 * 147 had no price at all, which is what left Bet of the Day rejecting 173 of
 * 286 picks for "no cached bookmaker price".
 *
 * 72h matches ODDS_CANDIDATE_HORIZON_MS deliberately: the same research bounds
 * both (odds density is near-total inside 72h and collapses past a week), and
 * two different horizons for the same question would be a bug waiting to
 * happen. Quota is unaffected by the widening itself — selectStaleOddsTargets
 * still prices a fixture beyond 24h exactly ONCE.
 */
export const ODDS_PUBLISHED_HORIZON_MS = 72 * 60 * 60 * 1000;

async function getPublishedOddsTargets(now: Date = new Date()): Promise<OddsTarget[]> {
  const rows = await prisma.prediction.findMany({
    where: {
      // Published picks, plus PENDING_REVIEW team totals: the publish guard
      // judges a team total on its exact quoted line, so a pending one whose
      // fixture was cached before team-total lines were retained can never
      // publish until its fixture is refetched. Pending rows of other markets
      // stay out — their prices are not a publication gate.
      OR: [
        { status: "PUBLISHED" },
        { status: "PENDING_REVIEW", marketType: "TEAM_TOTAL" },
      ],
      kickoff: { gt: now, lte: new Date(now.getTime() + ODDS_PUBLISHED_HORIZON_MS) },
      homeTeamApiId: { not: null },
      awayTeamApiId: { not: null },
    },
    select: { homeTeamApiId: true, awayTeamApiId: true, leagueApiId: true, kickoff: true, marketType: true },
  });

  const byKey = new Map<string, { matchKey: string; kickoff: Date; needsTeamTotal: boolean }>();
  for (const r of rows) {
    const key = matchKey(r);
    if (!key || !r.kickoff || r.kickoff <= now || !cupSupports(r.leagueApiId, "odds")) continue;
    const existing = byKey.get(key);
    if (existing) {
      if (r.marketType === "TEAM_TOTAL") existing.needsTeamTotal = true;
      continue;
    }
    byKey.set(key, { matchKey: key, kickoff: r.kickoff, needsTeamTotal: r.marketType === "TEAM_TOTAL" });
  }
  if (byKey.size === 0) return [];

  const details = await prisma.fixtureDetailCache.findMany({
    where: { matchKey: { in: [...byKey.keys()] }, fixtureApiId: { not: null } },
    select: { matchKey: true, fixtureApiId: true },
  });

  const targets: OddsTarget[] = [];
  for (const d of details) {
    const base = byKey.get(d.matchKey);
    if (base) targets.push({ matchKey: d.matchKey, fixtureApiId: d.fixtureApiId!, kickoff: base.kickoff, kind: "published", needsTeamTotal: base.needsTeamTotal });
  }
  return targets;
}

/** Refresh interval inside 24h of kickoff — prices move as the market firms up. */
export const ODDS_NEAR_KICKOFF_TTL_MS = 60 * 60 * 1000;
/**
 * Back-off before retrying a fixture whose last odds fetch failed.
 *
 * Without this, a fixture no bookmaker has priced is retried on EVERY cycle
 * forever: `!fetchedAt` alone means "never succeeded", which is permanently
 * true for a fixture that never gets priced. Measured on a live run — two such
 * fixtures re-spent a call each on eight consecutive cycles and would have gone
 * on doing so all day.
 *
 * An hour is long enough to stop the leak and short enough that a market
 * opening late is picked up the same day.
 */
export const ODDS_FAILED_RETRY_MS = 60 * 60 * 1000;
/** Inside this window of kickoff, a fixture is refreshed hourly rather than once. */

/**
 * Which targets are actually due, on the cadence the research justifies:
 * hourly inside 24h of kickoff, once beyond that.
 *
 * The asymmetry is measured, not assumed. Odds density is near-total inside
 * 72h (100% of sampled fixtures carried prices, 11-14 books deep) and collapses
 * past 7 days (13%, and thin where present), so a distant fixture re-polled
 * every hour spends quota re-confirming the same sparse answer. Inside a day of
 * kickoff the opposite is true: the book is deep, prices move, and a stale
 * quote is one a reader could act on wrongly.
 *
 * "Once beyond that" means once SUCCESSFULLY — a target whose last attempt
 * failed is still due, otherwise a single bad response would freeze a fixture
 * out of the slot for the rest of the day.
 */
export async function selectStaleOddsTargets(targets: OddsTarget[], now: Date = new Date()): Promise<OddsTarget[]> {
  if (targets.length === 0) return [];
  const existing = await prisma.fixtureOddsCache.findMany({
    where: { matchKey: { in: targets.map((t) => t.matchKey) } },
    select: { matchKey: true, fetchedAt: true, lastAttemptAt: true, oddsJson: true },
  });
  const byKey = new Map(existing.map((r) => [r.matchKey, r]));
  const hasTeamTotal = (matchKey: string) => {
    const markets = (byKey.get(matchKey)?.oddsJson as { markets?: Array<{ market?: string }> } | null)?.markets;
    return Array.isArray(markets) && markets.some((m) => m?.market === "Total - Home" || m?.market === "Total - Away");
  };

  const due = targets.filter((t) => {
    const row = byKey.get(t.matchKey);
    // A team-total pick whose cached row carries no team-total market was
    // trimmed before those lines were retained (or the books do not quote
    // them yet): due a refetch so the publish guard can judge the real price,
    // on the same hourly back-off as a failed fetch so an unquoted fixture is
    // not re-spent every cycle.
    if (t.needsTeamTotal && row?.fetchedAt && !hasTeamTotal(t.matchKey)) {
      const lastTry = row.lastAttemptAt ?? row.fetchedAt;
      return now.getTime() - lastTry.getTime() >= ODDS_FAILED_RETRY_MS;
    }
    if (!row?.fetchedAt) {
      // Never fetched, or every attempt so far failed. New targets are due
      // immediately; ones that already failed wait out the back-off rather than
      // re-spending a call on every cycle.
      if (!row?.lastAttemptAt) return true;
      return now.getTime() - row.lastAttemptAt.getTime() >= ODDS_FAILED_RETRY_MS;
    }
    // Candidates are priced ONCE. Their price is only ever read to decide
    // whether a fixture is worth generating a bolder pick for — a decision made
    // once — and no reader ever sees it, so re-polling them would be the whole
    // cost of the widened scope multiplied by 24 for no benefit.
    if (t.kind === "candidate") return false;
    const nearKickoff = t.kickoff.getTime() - now.getTime() <= ODDS_NEAR_KICKOFF_WINDOW_MS;
    if (!nearKickoff) return false;
    return now.getTime() - row.fetchedAt.getTime() >= ODDS_NEAR_KICKOFF_TTL_MS;
  });

  /**
   * BREADTH FIRST: a fixture with NO price outranks one being re-priced.
   *
   * The previous order was published-before-candidate, then soonest kickoff,
   * which starves the far end of the horizon whenever the queue is longer than
   * `limit`. Near-kickoff published picks are re-priced hourly and sort first
   * by kickoff, so they refilled the head of the queue on every cycle while
   * fixtures 24-72h out — the ones with no price at all — never reached it.
   * A run capped at 25 spent all 25 on fixtures that already had a readable
   * quote.
   *
   * Getting SOME price onto every fixture is worth more than getting the
   * freshest possible price onto a few: an unpriced fixture is invisible to Bet
   * of the Day and to VIP/PREMIUM targeting, whereas an hour-old quote is
   * merely slightly stale. Within each group the old order is kept, so
   * near-kickoff freshness still wins among equals.
   */
  const priced = (t: OddsTarget) =>
    byKey.get(t.matchKey)?.fetchedAt != null && (!t.needsTeamTotal || hasTeamTotal(t.matchKey));
  return due.sort(
    (a, b) =>
      Number(priced(a)) - Number(priced(b)) ||
      Number(a.kind === "candidate") - Number(b.kind === "candidate") ||
      a.kickoff.getTime() - b.kickoff.getTime(),
  );
}

/**
 * Fetch and store one fixture's odds.
 *
 * Same write invariants as every other refresh here: `fetchedAt` and
 * `oddsJson` are touched only on a real hit, so a failed cycle leaves the
 * previous prices readable rather than blanking the Bet of the Day slot.
 *
 * An empty response is recorded as a FAILURE rather than as an empty success,
 * which is the opposite of the choice H2HCache makes. The reasoning differs
 * because the fact differs: "these two have never met" is a real answer about
 * the world, whereas "no bookmaker has priced this yet" is a temporary state
 * that will change before kickoff — so it should stay due for another attempt,
 * not be cached as settled.
 */
/** refreshOddsCache detail when the daily budget gate refused the call (nothing written). */
export const ODDS_BUDGET_REFUSED = "Daily api-football budget reached for this caller — not attempted";

export async function refreshOddsCache(target: OddsTarget, fence?: { key: string; holder: string }): Promise<{ matchKey: string; result: "ok" | "failed" | "error"; detail?: string }> {
  const now = new Date();
  const base = { matchKey: target.matchKey, fixtureApiId: target.fixtureApiId };
  // Manual recovery must still own its lease at the cache-write boundary.
  // Normal scheduled writers retain the existing path and make no extra queries.
  const persistOdds = async (args: Prisma.FixtureOddsCacheUpsertArgs) => {
    if (!fence) return prisma.fixtureOddsCache.upsert(args);
    return prisma.$transaction(async tx => {
      const held = await tx.appLock.updateMany({where:{key:fence.key,holder:fence.holder,expiresAt:{gt:new Date()}},data:{acquiredAt:new Date()}});
      if (held.count !== 1) throw new Error("RECOVERY_LEASE_LOST_BEFORE_CACHE_WRITE");
      return tx.fixtureOddsCache.upsert(args);
    },{timeout:3000,maxWait:1000});
  };

  let raw: Awaited<ReturnType<typeof getOdds>> = null;
  try {
    raw = await getOdds(target.fixtureApiId);
  } catch (err: any) {
    const lastError = err?.message ?? String(err);
    await persistOdds({ where: { matchKey: target.matchKey }, create: { ...base, lastAttemptAt: now, lastError }, update: { lastAttemptAt: now, lastError } })
      .catch(() => {});
    return { matchKey: target.matchKey, result: "error", detail: lastError };
  }

  const trimmed = trimOdds(raw?.[0]);
  // Refused by OUR OWN daily budget gate: no request reached the provider, so
  // nothing was learned about this fixture. Recording it as an attempt put the
  // fixture into the paid pass's 60-minute fetch backoff, and the general odds
  // job re-stamped it every 15 minutes once the day's budget was spent, so the
  // paid pass never used its reserved requests (23 Nov 2026: 16 Champions
  // League candidates, 0 odds calls). Leave the cache row exactly as it was.
  if (raw === null && !(await hasBudget())) {
    return { matchKey: target.matchKey, result: "failed", detail: ODDS_BUDGET_REFUSED };
  }
  if (!trimmed) {
    const lastError = raw === null ? "No response from api-football — see server logs" : "No bookmaker prices quoted for this fixture yet";
    await persistOdds({ where: { matchKey: target.matchKey }, create: { ...base, lastAttemptAt: now, lastError }, update: { lastAttemptAt: now, lastError } })
      .catch(() => {});
    return { matchKey: target.matchKey, result: "failed", detail: lastError };
  }

  const payload = {
    ...base,
    oddsJson: trimmed as unknown as Prisma.InputJsonValue,
    bookmakerCount: trimmed.bookmakerCount,
    fetchedAt: now,
    lastAttemptAt: now,
    lastError: null,
  };
  await persistOdds({ where: { matchKey: target.matchKey }, create: payload, update: payload });
  return { matchKey: target.matchKey, result: "ok", detail: `${trimmed.bookmakerCount} bookmakers, ${trimmed.markets.length} markets` };
}
