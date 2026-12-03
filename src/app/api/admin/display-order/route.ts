import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { lagosDayBounds } from "@/lib/lagosDate";
import { feedDayOffset, parseFeedDay } from "@/lib/feedDays";
import { NOT_PAID_ONLY } from "@/lib/paidOnly";
import { HIDDEN_LEG_EXCLUSION } from "@/lib/comboLegs";
import { orderForDisplay } from "@/lib/predictionOrdering";
import { isMarqueePick } from "@/lib/marqueeClubs";
import { planFromRows, storedFields, validatePlan } from "@/lib/displayOrderPlan";
import { loadFavouredTeams } from "@/lib/favouredClubsLoader";

/**
 * The administrator's front-page order for one Lagos day (src/lib/displayOrderPlan.ts).
 *
 * GET  ?date=today|tomorrow|...  the day's published free picks, in the order
 *      the site shows them now, with the stored plan.
 * PUT  { date, pinned: id[], demoted: id[] }  replaces the plan for that day.
 *
 * Scope: published, not paid-only, not a hidden combo leg, kickoff in the day.
 * Paid feeds keep their own order; a pin never changes a pick's tier or tags.
 */
async function dayRows(date: string | null) {
  const bounds = lagosDayBounds(feedDayOffset(parseFeedDay(date ?? undefined)));
  return prisma.prediction.findMany({
    where: { status: "PUBLISHED", kickoff: { gte: bounds.start, lt: bounds.end }, ...NOT_PAID_ONLY, ...HIDDEN_LEG_EXCLUSION },
    select: {
      id: true, homeTeam: true, awayTeam: true, homeTeamApiId: true, awayTeamApiId: true, leagueName: true, leagueApiId: true,
      market: true, pick: true, confidence: true, kickoff: true, outcome: true, publishedAt: true,
      displayPin: true, displayDemoted: true, categories: { select: { category: true } },
    },
    take: 600,
  });
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const rows = await dayRows(new URL(req.url).searchParams.get("date"));
  await loadFavouredTeams();
  // The automatic order (marquee clubs, then confidence), without the stored
  // plan: the page lays the plan over it, so an unpinned pick drops back to
  // where the site would put it on its own.
  const ordered = orderForDisplay(rows.map((r) => ({ ...r, displayPin: null, displayDemoted: false }))).map((r) => ({
    ...r, categories: r.categories.map((c) => c.category), marquee: isMarqueePick(r),
  }));
  return NextResponse.json({ rows: ordered, plan: planFromRows(rows) });
}

const Body = z.object({
  date: z.string().optional(),
  pinned: z.array(z.string().min(1)).max(200),
  demoted: z.array(z.string().min(1)).max(600),
});

export async function PUT(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid order" }, { status: 400 });
  const rows = await dayRows(parsed.data.date ?? null);
  const scope = rows.map((r) => r.id);
  let plan;
  try {
    plan = validatePlan({ pinned: parsed.data.pinned, demoted: parsed.data.demoted }, new Set(scope));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 409 });
  }
  const before = new Map(rows.map((r) => [r.id, r]));
  const changes = storedFields(plan, scope).filter((f) => {
    const r = before.get(f.id)!;
    return r.displayPin !== f.displayPin || r.displayDemoted !== f.displayDemoted;
  });
  await prisma.$transaction(changes.map((f) => prisma.prediction.update({ where: { id: f.id }, data: { displayPin: f.displayPin, displayDemoted: f.displayDemoted } })));
  return NextResponse.json({ ok: true, changed: changes.length, plan });
}
