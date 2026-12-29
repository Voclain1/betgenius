import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { parseCuratedRequest } from "@/lib/paidTopGames";
import { deriveMarketAndPick, deriveOverUnderText, type Selection } from "@/lib/markets";
import { PAID_REVIEW_PROVENANCE } from "@/lib/paidOnly";
import { setPredictionCategories } from "@/lib/predictions";
export const dynamic = "force-dynamic";
/** Admin-curated top-game pick: creates PENDING_REVIEW paid-review row only.
 *  Final approve/reject stays in Paid Picks Review. Odds required, Silver/Bronze
 *  only, audited, idempotent via audit key. Never auto-posts to subscribers. */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role) || !session?.user.id) return NextResponse.json({ ok: false, error: "Admins only." }, { status: 403 });
  const parsed = parseCuratedRequest(await req.json().catch(() => null));
  if (!parsed.ok) return NextResponse.json({ ok: false, error: parsed.error }, { status: 400 });
  const v = parsed.value;
  const prior = await prisma.auditLog.findFirst({ where: { action: "PAID_CURATED_CREATE", detail: { path: ["idempotencyKey"], equals: v.idempotencyKey } } }).catch(() => null);
  if (prior) return NextResponse.json({ ok: true, replayed: true, message: "Already created. Nothing duplicated." });
  const src = await prisma.prediction.findUnique({ where: { id: v.sourcePredictionId },
    select: { fixtureApiId: true, leagueApiId: true, leagueName: true, homeTeam: true, awayTeam: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, matchPreview: true } });
  if (!src?.kickoff || src.kickoff.getTime() < Date.now() + 3600e3) return NextResponse.json({ ok: false, error: "That game is too close or gone." }, { status: 409 });
  const clash = await prisma.prediction.findFirst({ where: { fixtureApiId: src.fixtureApiId ?? undefined,
    status: { in: ["PENDING_REVIEW", "APPROVED", "PUBLISHED"] }, categories: { some: { category: { in: ["VIP", "PREMIUM"] } } } }, select: { id: true } });
  if (src.fixtureApiId && clash) return NextResponse.json({ ok: false, error: "This game already has a paid pick waiting/live." }, { status: 409 });
  const { market, pick } = deriveMarketAndPick(v.marketType, v.selection as Selection, src.homeTeam, src.awayTeam);
  const ou = v.marketType === "OVER_UNDER" ? v.selection as { line: number; direction: "OVER" | "UNDER" } : null;
  const p = await prisma.prediction.create({ data: {
    category: "VIP", fixtureApiId: src.fixtureApiId, leagueApiId: src.leagueApiId, leagueName: src.leagueName,
    homeTeam: src.homeTeam, awayTeam: src.awayTeam, homeTeamApiId: src.homeTeamApiId, awayTeamApiId: src.awayTeamApiId,
    kickoff: src.kickoff, status: "PENDING_REVIEW", marketType: v.marketType, selection: v.selection as object,
    manualSettlementOnly: false, market, pick, ouLine: ou?.line ?? 2.5, ouDirection: ou?.direction ?? "OVER",
    overUnder: deriveOverUnderText(ou?.line ?? 2.5, ou?.direction ?? "OVER"), odds: v.odds, confidence: Math.round(v.confidence),
    reasoning: v.reasoning, matchPreview: src.matchPreview, authorId: session.user.id, provenance: PAID_REVIEW_PROVENANCE,
    marketConfirmation: { metal: v.metal, tier: "VIP", adminCurated: true, entryPrice: v.odds, bookmakers: v.bookmakers,
      marketProbability: Math.round(1000 / v.odds) / 10, calibratedConfidence: v.confidence,
      reasons: [{ detail: `Admin-curated top game (${v.metal.toLowerCase()}): odds ${v.odds.toFixed(2)} from ${v.bookmakers} bookmaker(s)` }] },
  } });
  await setPredictionCategories(p.id, ["VIP", "PREMIUM"], undefined, undefined, { manual: true, manualCategories: ["VIP", "PREMIUM"] });
  await recordAudit({ action: "PAID_CURATED_CREATE", actorId: session.user.id, actorEmail: session.user.email ?? null,
    targetType: "prediction", targetId: p.id, detail: { idempotencyKey: v.idempotencyKey, metal: v.metal, marketType: v.marketType, selection: v.selection, odds: v.odds, bookmakers: v.bookmakers, fixture: `${src.homeTeam} v ${src.awayTeam}` }, req });
  return NextResponse.json({ ok: true, id: p.id, message: `${pick} (${v.metal.toLowerCase()}) is waiting in Paid Picks Review. Approve it there to post to subscribers.` });
}
