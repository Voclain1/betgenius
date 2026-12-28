import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { lagosDayBounds } from "@/lib/lagosDate";
import { feedDayOffset, type FeedDay } from "@/lib/feedDays";
import { orderForDisplay } from "@/lib/predictionOrdering";
import type { Prisma } from "@prisma/client";
import { NOT_PAID_ONLY } from "@/lib/paidOnly";
import { FREE_REASSESSMENT_VISIBLE } from "@/lib/reassessment/visibility";
import { MARKET_HUB_EXCLUDED_CATEGORIES, onePerMatchAndPick } from "@/lib/marketHubs";
import { strongestPerFixture } from "@/lib/categoryDedupe";
import { loadFavouredTeams } from "@/lib/favouredClubsLoader";

/**
 * Every market page lists free-tier tips only: no VIP or Premium tag, primary
 * or linked, and none of the dedicated paid-pass rows (src/lib/marketHubs.ts).
 */
const FREE_TIERS_ONLY: Prisma.PredictionWhereInput = {
  ...NOT_PAID_ONLY,
  // Mirrors FREE category feed visibility on BTTS, DC, wins and goals pages.
  ...FREE_REASSESSMENT_VISIBLE,
  category: { notIn: [...MARKET_HUB_EXCLUDED_CATEGORIES] },
  categories: { none: { category: { in: [...MARKET_HUB_EXCLUDED_CATEGORIES] } } },
};

/** One bounded read for the exact Over 2.5 Goals selection shown by the hub. */
export const getOver25Predictions = cache(async (day: FeedDay = "today") => {
  await loadFavouredTeams();
  const bounds = lagosDayBounds(feedDayOffset(day));
  const rows = await prisma.prediction.findMany({
    where: {
      ...FREE_TIERS_ONLY,
      status: "PUBLISHED",
      kickoff: { gte: bounds.start, lt: bounds.end },
      marketType: "OVER_UNDER",
      AND: [
        { selection: { path: ["line"], equals: 2.5 } },
        { selection: { path: ["direction"], equals: "OVER" } },
      ],
    },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    include: {
      categories: true,
      aiJob: { select: { model: true } },
      fixture: { include: { homeTeam: true, awayTeam: true, league: true } },
    },
    take: 60,
  });
  return orderForDisplay(strongestPerFixture(onePerMatchAndPick(rows))).map(({ aiJob: _aiJob, ...row }) => row);
});

/** One bounded read for all Both Teams to Score selections, Yes and No. */
export const getBttsPredictions = cache(async (day: FeedDay = "today") => {
  await loadFavouredTeams();
  const bounds = lagosDayBounds(feedDayOffset(day));
  const rows = await prisma.prediction.findMany({
    where: {
      ...FREE_TIERS_ONLY,
      status: "PUBLISHED",
      kickoff: { gte: bounds.start, lt: bounds.end },
      marketType: "BTTS",
    },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    include: {
      categories: true,
      aiJob: { select: { model: true } },
      fixture: { include: { homeTeam: true, awayTeam: true, league: true } },
    },
    take: 60,
  });
  return orderForDisplay(strongestPerFixture(onePerMatchAndPick(rows))).map(({ aiJob: _aiJob, ...row }) => row);
});

/** One bounded read for all three structured Double Chance selections. */
export const getDoubleChancePredictions = cache(async (day: FeedDay = "today") => {
  await loadFavouredTeams();
  const bounds = lagosDayBounds(feedDayOffset(day));
  const rows = await prisma.prediction.findMany({
    where: {
      ...FREE_TIERS_ONLY,
      status: "PUBLISHED",
      kickoff: { gte: bounds.start, lt: bounds.end },
      marketType: "DOUBLE_CHANCE",
    },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    include: {
      categories: true,
      aiJob: { select: { model: true } },
      fixture: { include: { homeTeam: true, awayTeam: true, league: true } },
    },
    take: 60,
  });
  return orderForDisplay(strongestPerFixture(onePerMatchAndPick(rows))).map(({ aiJob: _aiJob, ...row }) => row);
});

/** One bounded read for straight wins: a home or away win, never a draw. */
export const getStraightWinPredictions = cache(async (day: FeedDay = "today") => {
  await loadFavouredTeams();
  const bounds = lagosDayBounds(feedDayOffset(day));
  const rows = await prisma.prediction.findMany({
    where: {
      ...FREE_TIERS_ONLY,
      status: "PUBLISHED",
      kickoff: { gte: bounds.start, lt: bounds.end },
      marketType: "MATCH_WINNER",
      OR: [
        { selection: { path: ["value"], equals: "HOME" } },
        { selection: { path: ["value"], equals: "AWAY" } },
      ],
    },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    include: {
      categories: true,
      aiJob: { select: { model: true } },
      fixture: { include: { homeTeam: true, awayTeam: true, league: true } },
    },
    take: 60,
  });
  return orderForDisplay(strongestPerFixture(onePerMatchAndPick(rows))).map(({ aiJob: _aiJob, ...row }) => row);
});

/** Correct Score daily feed: published exact-scoreline picks, free tiers only. */
export const getCorrectScorePredictions = cache(async (day: FeedDay = "today") => {
  await loadFavouredTeams();
  const bounds = lagosDayBounds(feedDayOffset(day));
  const rows = await prisma.prediction.findMany({
    where: { ...FREE_TIERS_ONLY, status: "PUBLISHED", kickoff: { gte: bounds.start, lt: bounds.end }, marketType: "CORRECT_SCORE" },
    orderBy: [{ kickoff: "asc" }, { id: "asc" }],
    include: { categories: true, aiJob: { select: { model: true } }, fixture: { include: { homeTeam: true, awayTeam: true, league: true } } },
    take: 60,
  });
  return orderForDisplay(strongestPerFixture(onePerMatchAndPick(rows))).map(({ aiJob: _aiJob, ...row }) => row);
});

import { companionKey, scoreLabel, type CorrectScoreCompanion } from "@/lib/correctScoreCompanion";
/** Map fixture -> separate correct-score pick for Today/Featured column. */
export const getCorrectScoreCompanions = cache(async (day: FeedDay = "today") => {
  const rows = await getCorrectScorePredictions(day);
  const map = new Map<string, CorrectScoreCompanion>();
  for (const r of rows as any[]) { const k=companionKey(r); if(k&&!map.has(k)) map.set(k,{pick:r.pick,score:scoreLabel(r.selection,r.pick)}); }
  return map;
});
