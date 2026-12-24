import { strongestPerFixture } from "@/lib/categoryDedupe";
import { earlyFixtureMode } from "@/lib/generation/earlyFixturePolicy";
import { cache } from "react";
import { NOT_PAID_ONLY } from "@/lib/paidOnly";
import { prisma } from "@/lib/prisma";
import type { PredictionCategory } from "@/lib/enums";
import { lagosDayBounds } from "@/lib/lagosDate";
import { feedDayOffset, type FeedDay } from "@/lib/feedDays";
export { FEED_DAYS, parseFeedDay, dayShowsOutcomes, dayHref, feedDayHref } from "@/lib/feedDays";
export type { FeedDay } from "@/lib/feedDays";
import { orderForDisplay } from "@/lib/predictionOrdering";
import { goalsFeedRows } from "@/lib/goalsCategory";
import { tagFeedHiddenLegExclusion } from "@/lib/comboLegs";
import { PREMIUM_CONFIDENCE_FLOOR, VIP_CONFIDENCE_FLOOR } from "@/lib/geniusCuration";
import { loadFavouredTeams } from "@/lib/favouredClubsLoader";
import { paidMetalsEnabled } from "@/lib/paidMetals";

/** Tag-based feeds that must not surface hidden combo legs. TODAY, SAME_GAME_DOUBLE and GOALS handle legs in their own filters. */
/** The feeds a paid-only pick may appear in. */
const PAID_FEEDS: ReadonlySet<PredictionCategory> = new Set<PredictionCategory>(["VIP", "PREMIUM"]);
/** Rows a category page shows, after ranking. */
export const FEED_LIMIT = 60;
/** Rows read for ranking: a whole busy day, so the cut to FEED_LIMIT is made by the ranking, not by kickoff. */
export const FEED_QUERY_CAP = 400;

export const TAG_FEEDS_EXCLUDING_LEGS: ReadonlySet<PredictionCategory> = new Set<PredictionCategory>(["FEATURED", "GENIUS", "BANKER", "VIP", "PREMIUM", "BET_OF_THE_DAY"]);

// Shared between /predictions/[category] and the account dashboard so the
// two never end up running two slightly different queries for the same
// "published predictions in category X" data.

export const CATEGORY_SLUGS: Record<string, PredictionCategory> = {
  featured: "FEATURED",
  genius: "GENIUS",
  today: "TODAY",
  banker: "BANKER",
  vip: "VIP",
  premium: "PREMIUM",
  "bet-of-the-day": "BET_OF_THE_DAY",
  // Display-layer rename only: the enum, the DB column values and every
  // stored PredictionCategoryTag row still say SAME_GAME_DOUBLE. See
  // next.config.mjs for the redirect from the old slug.
  "combo-bets": "SAME_GAME_DOUBLE",
  goals: "GOALS",
};

export const CATEGORY_NAMES: Record<PredictionCategory, string> = {
  FEATURED: "Featured tips",
  GENIUS: "Genius tips",
  TODAY: "Today's predictions",
  BANKER: "Banker",
  VIP: "VIP tips",
  PREMIUM: "Premium tips",
  BET_OF_THE_DAY: "Bet of the Day",
  SAME_GAME_DOUBLE: "Combo Bets",
  GOALS: "Goals",
};

/**
 * One line saying what each feed IS, in the reader's terms.
 *
 * Lifted verbatim from the /predictions index, which is where this copy has
 * always lived, so the index card and the feed's own answer paragraph (see
 * src/lib/answerSummary.ts) describe a category identically instead of in two
 * separately-invented voices. Editing one place changes both.
 */
export const CATEGORY_BLURBS: Record<PredictionCategory, string> = {
  FEATURED: "Editor-picked, highest-conviction plays.",
  GENIUS: "Our highest-scoring picks of the day, ranked by confidence.",
  TODAY: "Football picks published for today's fixture card.",
  BANKER: "Up to seven of the day's highest-confidence picks, from any competition.",
  VIP: `VIP football tips and predictions for members, each rated ${VIP_CONFIDENCE_FLOOR}% confidence or higher.`,
  PREMIUM: `Premium football predictions and accumulators, each tip rated ${PREMIUM_CONFIDENCE_FLOOR}% confidence or higher.`,
  BET_OF_THE_DAY: "A single pick each day, taken from everything published that morning.",
  SAME_GAME_DOUBLE: "Two picks on the same match, combined into one selection.",
  GOALS: "Over 1.5 and Over 2.5 total-goals picks, and no other market.",
};

/**
 * Short labels for the chip on a prediction card and the dashboard tiles.
 *
 * The card used to print the raw enum, so a combo card was badged
 * "SAME_GAME_DOUBLE" and the daily pick "BET_OF_THE_DAY". CATEGORY_NAMES is
 * too long for a chip ("Featured tips"), so these are the short forms.
 */
export const CATEGORY_CHIP_LABELS: Record<PredictionCategory, string> = {
  FEATURED: "Featured",
  GENIUS: "Genius",
  TODAY: "Today",
  BANKER: "Banker",
  VIP: "VIP",
  PREMIUM: "Premium",
  BET_OF_THE_DAY: "Bet of the Day",
  SAME_GAME_DOUBLE: "Combo Bet",
  GOALS: "Goals",
};

/** Chip text for a category string that came from the database. */
export function categoryChipLabel(category: string): string {
  return CATEGORY_CHIP_LABELS[category as PredictionCategory] ?? category;
}

export const CATEGORY_TO_SLUG = Object.fromEntries(
  Object.entries(CATEGORY_SLUGS).map(([slug, cat]) => [cat, slug]),
) as Record<PredictionCategory, string>;

/** Date token and navigation helpers come from the pure feedDays module. */
/**
 * Which published rows belong to a feed, apart from the day: the tag, the
 * hidden-combo-leg exclusion and the paid-only rule. Shared by the feed itself
 * and the past-days results on the feed pages (src/lib/feedResults.ts), so a
 * past day can never list a row the feed would not have shown.
 */
export function categoryFeedWhere(cat: PredictionCategory) {
  return {
    status: "PUBLISHED" as const,
    // Reassessment is private; only an administrator can remove a published selection.
    // TODAY ignores category tags. Include the assembled double as part of
    // the regular mix, but continue excluding its internally tagged source
    // legs so one fixture never appears as three loose public picks.
    ...(cat === "TODAY"
      ? {
          OR: [
            { categories: { none: { category: "SAME_GAME_DOUBLE" } } },
            { marketType: "SAME_GAME_DOUBLE" },
          ],
        }
      : { categories: { some: { category: cat } } }),
    // The Doubles feed shows assembled DOUBLES, not the legs they are built
    // from. A multi-market generation tags its source rows SAME_GAME_DOUBLE
    // so they stay out of every other feed, which would otherwise make them
    // surface here as two loose single-market picks sitting beside the double
    // that already quotes them both.
    ...(cat === "SAME_GAME_DOUBLE" ? { marketType: "SAME_GAME_DOUBLE" } : {}),
    // GOALS is derived from the market, so the tag and the market already
    // agree; saying both keeps a mis-tagged row out rather than trusting
    // every writer. Source legs never carry GOALS, but excluding them here
    // too costs nothing. goalsFeedRows below re-checks line and direction.
    ...(cat === "GOALS"
      ? { marketType: "OVER_UNDER", categories: { some: { category: "GOALS" }, none: { category: "SAME_GAME_DOUBLE" } } }
      : {}),
    // Every other tag feed (Featured, Genius, Banker, VIP, Premium, Bet of the
    // Day): a hidden combo leg is not a pick of its own and never shows here,
    // whatever tag it carries. The one exception is a pre-cutover leg that is
    // still live, which stays until it settles so no live pick vanishes
    // mid-flight. Today, Combo Bets and Goals exclude legs above already. See
    // src/lib/comboLegs.ts.
    ...(TAG_FEEDS_EXCLUDING_LEGS.has(cat) ? tagFeedHiddenLegExclusion() : {}),
    // A paid-only pick is shown in VIP/PREMIUM and nowhere else. Without
    // this, Today (which ignores tags) and any feed whose tag a writer added
    // would show it unlocked: those pages decide the padlock by the FEED's
    // category, not the row's.
    ...(PAID_FEEDS.has(cat) ? {} : NOT_PAID_ONLY),
  };
}

// Shared between generateMetadata and the page body on /predictions/[category]
// (and now the dashboard) so a given category's predictions are only fetched
// once per request — React's cache() memoizes by arguments within a render pass.
// The day argument is part of the cache key, so callers MUST pass the same
// value the page resolved — generateMetadata and the body both pass it
// explicitly. Calling this once with and once without the argument would be
// two keys and therefore two queries for the same rows.
export const getCategoryPredictions = cache(async (cat: PredictionCategory, day: FeedDay = "today") => {
  const today = lagosDayBounds(feedDayOffset(day));
  await loadFavouredTeams();
  const found = await prisma.prediction.findMany({
    where: { ...categoryFeedWhere(cat), kickoff: { gte: today.start, lt: today.end } },
    // Deterministic, but not the order the page renders in — the ranking in
    // orderForDisplay decides that. The page shows at most FEED_LIMIT rows,
    // cut AFTER ranking: cutting the query by kickoff first dropped a busy
    // day's evening matches (the Champions League's 20:00 slots) before the
    // ranking, pins and marquee rule ever saw them.
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    include: { fixture: { include: { homeTeam: true, awayTeam: true, league: true } }, aiJob: { select: { model: true } } },
    take: FEED_QUERY_CAP,
  });
  const rows = cat === "GOALS" ? goalsFeedRows(found) : found;
  const ordered = orderForDisplay(rows, { marquee: !PAID_FEEDS.has(cat) });
  // One pick per match in every category feed: the strongest call only
  // (src/lib/categoryDedupe.ts). Combo Bets rows are exempt there.
  // Metals: paid feeds show EVERY qualified pick (multiple markets per
  // fixture, no 60-row cut) — subscribers paid for the full card. Free
  // feeds keep dedupe + FEED_LIMIT.
  const paidUnlimited = PAID_FEEDS.has(cat) && paidMetalsEnabled();
  const deduped = paidUnlimited ? ordered : strongestPerFixture(ordered);
  return deduped.slice(0, paidUnlimited ? FEED_QUERY_CAP : FEED_LIMIT).map(({ aiJob: _aiJob, ...row }) => row);
});


/**
 * Week-ahead published free category selections. Existing Yesterday/Today/
 * Tomorrow tabs remain unchanged. Date starts AFTER tomorrow to avoid doubles.
 */
export const getUpcomingWeekPredictions = cache(async (cat: PredictionCategory, anchor: string) => {
  if (earlyFixtureMode() !== "on" || ["VIP", "PREMIUM", "BET_OF_THE_DAY", "SAME_GAME_DOUBLE"].includes(cat)) return [];
  const now = new Date(anchor);
  const afterTomorrow = lagosDayBounds(1, now).end;
  const horizon = new Date(now.getTime() + 7 * 86_400_000);
  if (horizon <= afterTomorrow) return [];
  await loadFavouredTeams();
  const rows = await prisma.prediction.findMany({
    where: { ...categoryFeedWhere(cat), kickoff: { gte: afterTomorrow, lt: horizon } },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    include: { fixture: { include: { homeTeam: true, awayTeam: true, league: true } }, aiJob: { select: { model: true } } },
    take: 70,
  });
  const ranked = orderForDisplay(cat === "GOALS" ? goalsFeedRows(rows) : rows, { marquee: !PAID_FEEDS.has(cat) });
  return strongestPerFixture(ranked).map(({ aiJob: _aiJob, ...row }) => row);
});
