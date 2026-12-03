/**
 * Marquee clubs: the teams readers come to the site expecting to see, plus
 * the leaders and in-form teams of the leagues below (FAVOURED_LEAGUES).
 *
 * Owner's direction, 3 Dec 2026: on every FREE surface (homepage sections and
 * category feeds), a pick on a match involving one of these clubs leads,
 * whatever its confidence, unless the pick is not good enough
 * (FAVOURED_MIN_CONFIDENCE). Paid feeds (VIP, PREMIUM) keep their own ranking.
 * An administrator's pin or demotion (src/lib/predictionOrdering.ts) still
 * overrides this.
 *
 * The evidence (scripts/diagnose-big-matches.ts, 90 days to 3 Dec 2026):
 * picks on these clubs won 72.4% at an average stated confidence of 70.3
 * (n=478), against 68.5% for every other pick. They were being ranked 24th to
 * 63rd on the days they played, below lower-league picks with a higher number.
 *
 * Ids are API-Football team ids. A club is listed once, for every competition
 * it plays in (league, cup, Europe).
 */
export const MARQUEE_CLUBS: Readonly<Record<number, string>> = {
  // England
  40: "Liverpool", 50: "Manchester City", 33: "Manchester United", 42: "Arsenal", 49: "Chelsea",
  47: "Tottenham", 34: "Newcastle", 66: "Aston Villa",
  // Spain
  541: "Real Madrid", 529: "Barcelona", 530: "Atletico Madrid",
  // Germany
  157: "Bayern Munich", 165: "Borussia Dortmund", 168: "Bayer Leverkusen", 173: "RB Leipzig",
  // Italy
  496: "Juventus", 505: "Inter", 489: "AC Milan", 492: "Napoli", 497: "AS Roma", 487: "Lazio", 499: "Atalanta",
  // France
  85: "Paris Saint Germain", 81: "Marseille",
  // Portugal and the Netherlands
  211: "Benfica", 212: "FC Porto", 228: "Sporting CP", 194: "Ajax", 197: "PSV",
};

/**
 * Favoured clubs beyond the fixed list: league leaders and in-form teams, read
 * from the standings the site already caches (src/lib/favouredClubsLoader.ts).
 * Held here so the comparators stay synchronous and client-safe; the loader
 * refreshes it on the server before a list is ranked.
 *
 * Which leagues and how deep (owner's direction, 3 Dec 2026): the top five
 * leagues, then Portugal, the Netherlands, Belgium, Turkey, Scotland and the
 * leagues of that level. `top` is how many places from the top are favoured;
 * a team further down is favoured when it is in form (FORM_MIN_WINS wins in
 * its last five) and in the top half.
 */
export const FAVOURED_LEAGUES: Readonly<Record<number, { name: string; top: number }>> = {
  39: { name: "Premier League", top: 6 }, 140: { name: "La Liga", top: 4 }, 135: { name: "Serie A", top: 4 },
  78: { name: "Bundesliga", top: 4 }, 61: { name: "Ligue 1", top: 4 },
  94: { name: "Primeira Liga", top: 3 }, 88: { name: "Eredivisie", top: 3 }, 144: { name: "Belgian Pro League", top: 3 },
  203: { name: "Süper Lig", top: 3 }, 179: { name: "Scottish Premiership", top: 2 }, 197: { name: "Greek Super League", top: 2 },
  218: { name: "Austrian Bundesliga", top: 2 }, 207: { name: "Swiss Super League", top: 2 }, 119: { name: "Danish Superliga", top: 2 },
};
export const FORM_MIN_WINS = 4;

/** A pick on a favoured match still has to be good enough: below this confidence it gets no favour. */
export const FAVOURED_MIN_CONFIDENCE = 60;

type StandingLike = { rank: number; teamId: number; played?: number; form?: string | null };

/** The favoured teams one league's standings name. Pure. */
export function favouredFromStandings(leagueApiId: number, rows: readonly StandingLike[]): number[] {
  const rule = FAVOURED_LEAGUES[leagueApiId];
  if (!rule || !rows.length) return [];
  const half = Math.ceil(rows.length / 2);
  const wins = (form: string | null | undefined) => (form ?? "").slice(-5).split("").filter((c) => c.toUpperCase() === "W").length;
  return rows.filter((r) => r.rank <= rule.top || (r.rank <= half && wins(r.form) >= FORM_MIN_WINS)).map((r) => r.teamId);
}

let dynamicFavoured: ReadonlySet<number> = new Set();
/** Replace the standings-based favoured teams (the loader calls this). */
export function setDynamicFavoured(ids: Iterable<number>): void { dynamicFavoured = new Set(ids); }
export const dynamicFavouredTeams = (): ReadonlySet<number> => dynamicFavoured;

export const isMarqueeClub = (teamApiId: number | null | undefined): boolean => teamApiId != null && teamApiId in MARQUEE_CLUBS;
export const isFavouredTeam = (teamApiId: number | null | undefined): boolean => isMarqueeClub(teamApiId) || (teamApiId != null && dynamicFavoured.has(teamApiId));

type FavourRow = { homeTeamApiId?: number | null; awayTeamApiId?: number | null; confidence?: number | null };

/** Does this pick's match involve a favoured club (fixed list, leaders or in form)? */
export const isMarqueePick = (row: FavourRow): boolean => isFavouredTeam(row.homeTeamApiId) || isFavouredTeam(row.awayTeamApiId);

/**
 * 0 for a favoured match whose pick is good enough, 1 otherwise: sorts those
 * picks first. A locked row (confidence blanked) counts as good enough.
 */
export const marqueeRank = (row: FavourRow): number =>
  isMarqueePick(row) && (row.confidence == null || row.confidence >= FAVOURED_MIN_CONFIDENCE) ? 0 : 1;
