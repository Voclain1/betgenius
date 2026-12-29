import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { setPredictionCategories } from "@/lib/predictions";
import { ADMIN_MARKET_TYPES, isValidSelection, deriveMarketAndPick, deriveOverUnderText } from "@/lib/markets";
import { normalizeName } from "@/lib/slug";
import { normalizeLeagueName } from "@/lib/leagues";
import { z } from "zod";
import { COMBO_MARKET_TYPE } from "@/lib/comboAdmin";
import { leagueTeamMismatch, LEAGUE_TEAM_MISMATCH } from "@/lib/leagueTeamCheck";

/**
 * ?marketType=SAME_GAME_DOUBLE returns assembled doubles only: the admin
 * "Combo Bets" view. Filtered here rather than in the page, because the
 * unfiltered list is capped at the newest 200 rows and, at generation volume,
 * that cap would push most doubles out of reach. Matches marketType, not the
 * SAME_GAME_DOUBLE tag, which the hidden source legs carry too.
 */
const ListQuery = z.object({
  marketType: z.literal(COMBO_MARKET_TYPE).optional(),
  status: z.enum(["DRAFT", "PENDING_REVIEW", "APPROVED", "PUBLISHED", "ARCHIVED"]).optional(),
  cursor: z.string().min(1).optional(),
});

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const query = ListQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!query.success) return NextResponse.json({ error: query.error.flatten() }, { status: 400 });
  const items = await prisma.prediction.findMany({
    where: {
      ...(query.data.marketType ? { marketType: query.data.marketType } : {}),
      ...(query.data.status ? { status: query.data.status } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 201,
    ...(query.data.cursor ? { cursor: { id: query.data.cursor }, skip: 1 } : {}),
    include: {
      author: true, approvedBy: true, categories: true, fixture: { include: { homeTeam: true, awayTeam: true } },
      // Which model wrote it, so the list can flag a fallback model's pick.
      aiJob: { select: { model: true } },
      revisions: { where: { kind: { in: ["EARLY_HOLD", "EARLY_REVIEW_READY"] } },
        orderBy: { recordedAt: "desc" }, take: 1, select: { kind: true, reason: true } },
    },
  });
  return NextResponse.json({
    items: items.slice(0, 200),
    nextCursor: items.length > 200 ? items[199].id : null,
  });
}

const CreateBody = z.object({
  fixtureId: z.string().optional(),
  categories: z.array(z.enum(["FEATURED", "GENIUS", "TODAY", "BANKER", "VIP", "PREMIUM"])).min(1),
  leagueApiId: z.number().optional(),
  leagueName: z.string().optional(),
  homeTeam: z.string().optional(),
  awayTeam: z.string().optional(),
  kickoff: z.coerce.date().optional(),
  marketType: z.enum(ADMIN_MARKET_TYPES),
  selection: z.any().optional(),
  otherMarket: z.string().optional(),
  otherPick: z.string().optional(),
  ouLine: z.number().positive(),
  ouDirection: z.enum(["OVER", "UNDER"]),
  confidence: z.number().min(0).max(100),
  reasoning: z.string(),
  matchPreview: z.string().optional(),
  leagueConfirmed: z.boolean().optional(),
});

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = CreateBody.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const { categories, marketType, selection, otherMarket, otherPick, ouLine, ouDirection, leagueConfirmed, ...rest } = parsed.data;
  if (!leagueConfirmed) {
    const mismatch = await leagueTeamMismatch({ leagueApiId: rest.leagueApiId, leagueName: rest.leagueName, home: rest.homeTeam, away: rest.awayTeam });
    if (mismatch) return NextResponse.json({ error: mismatch, code: LEAGUE_TEAM_MISMATCH }, { status: 409 });
  }
  const leagueName = rest.leagueName == null ? rest.leagueName : normalizeLeagueName(rest.leagueName);
  if (rest.leagueName != null && !leagueName) {
    return NextResponse.json({ error: "leagueName must be a real competition name, not a placeholder" }, { status: 400 });
  }

  if (marketType === "OTHER") {
    if (!otherMarket || !otherPick) {
      return NextResponse.json({ error: "market and pick are required when market type is Other" }, { status: 400 });
    }
  } else if (!isValidSelection(marketType, selection)) {
    return NextResponse.json({ error: `Selection is incomplete for market type ${marketType}` }, { status: 400 });
  }

  const { market, pick } =
    marketType === "OTHER" ? { market: otherMarket!, pick: otherPick! } : deriveMarketAndPick(marketType, selection, rest.homeTeam, rest.awayTeam);

  const p = await prisma.prediction.create({
    data: {
      ...rest,
      // Trim/collapse whitespace so a stray double-space or trailing space
      // can't produce a second league/team slug for what's really the same
      // one (src/lib/slug.ts computes slugs from these fields at read time).
      leagueName,
      homeTeam: rest.homeTeam != null ? normalizeName(rest.homeTeam) : rest.homeTeam,
      awayTeam: rest.awayTeam != null ? normalizeName(rest.awayTeam) : rest.awayTeam,
      category: categories[0],
      marketType,
      selection: marketType === "OTHER" ? undefined : selection,
      manualSettlementOnly: marketType === "OTHER",
      market,
      pick,
      ouLine,
      ouDirection,
      overUnder: deriveOverUnderText(ouLine, ouDirection),
      authorId: session!.user.id,
      status: "PENDING_REVIEW",
    },
  });
  await setPredictionCategories(p.id, categories, undefined, undefined, { manual: true, manualCategories: categories });
  return NextResponse.json({ prediction: p });
}
