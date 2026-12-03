/**
 * Marquee clubs: the teams readers come to the site expecting to see.
 *
 * Owner's direction, 3 Dec 2026: on every FREE surface (homepage sections and
 * category feeds), a pick on a match involving one of these clubs leads,
 * whatever its confidence. Paid feeds (VIP, PREMIUM) keep their own ranking.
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

export const isMarqueeClub = (teamApiId: number | null | undefined): boolean => teamApiId != null && teamApiId in MARQUEE_CLUBS;

/** Does this pick's match involve a marquee club? */
export const isMarqueePick = (row: { homeTeamApiId?: number | null; awayTeamApiId?: number | null }): boolean =>
  isMarqueeClub(row.homeTeamApiId) || isMarqueeClub(row.awayTeamApiId);

/** 0 for a marquee match, 1 otherwise: sorts marquee picks first. */
export const marqueeRank = (row: { homeTeamApiId?: number | null; awayTeamApiId?: number | null }): number => (isMarqueePick(row) ? 0 : 1);
