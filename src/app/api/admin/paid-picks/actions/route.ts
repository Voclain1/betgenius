import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { JOB_GENERATE_VIP_PREMIUM, recordJobRun } from "@/lib/jobRuns";
import { runVipPremiumGeneration } from "@/lib/generation/worker";
import { applyVipPremiumGate, vipPremiumQuotaRemaining, VIP_PREMIUM_DAILY_SPEND_CAP } from "@/lib/vipPremiumPipeline";
import { parsePaidAdminRequest, paidAdminGate, PAID_ADMIN_MAX_ATTEMPTS } from "@/lib/paidAdminControls";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Admin explicit controls (Voclain, 26 Dec 2026): Retry / Fix / Generate now
 * for paid picks — unless it touches the quality gate. This only re-runs the
 * existing dedicated pass + gate, exactly as the scheduled route does:
 * fresh prices are warmed, providers retry through the normal chain, and the
 * same floors/books/freshness/metals decide. Bronze/near-miss picks are held
 * for the admin's decision, never auto-published; published picks untouched.
 * Admin session only (no cron secret), confirm required, idempotent,
 * 10-minute cooldown, audited. The generation lease inside the worker makes
 * overlap with a scheduled run stand down safely.
 */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role) || !session?.user.id)
    return NextResponse.json({ ok: false, error: "Admins only." }, { status: 403 });

  const parsed = parsePaidAdminRequest(await req.json().catch(() => null));
  if (!parsed) return NextResponse.json({ ok: false, error: "Please confirm the action first." }, { status: 400 });
  const { action, idempotencyKey } = parsed;

  const history = await prisma.auditLog.findMany({
    where: { action: { startsWith: "PAID_PICKS_MANUAL_" }, at: { gte: new Date(Date.now() - 24 * 3_600_000) } },
    orderBy: { at: "desc" }, take: 50,
    select: { action: true, at: true, detail: true },
  }).catch(() => []);
  const gate = paidAdminGate(history.map((h) => ({ action: h.action, createdAt: h.at, detail: h.detail })), idempotencyKey);
  if (gate.kind === "replay")
    return NextResponse.json({ ok: true, replayed: true, message: "That run already happened. Nothing was run twice." });
  if (gate.kind === "cooldown")
    return NextResponse.json({ ok: false, error: `Please wait about ${Math.ceil(gate.retryAfterSeconds / 60)} minute(s) before running this again.`, retryAfterSeconds: gate.retryAfterSeconds }, { status: 429 });

  const quotaBefore = await vipPremiumQuotaRemaining();
  const startedAt = Date.now();
  // Audit BEFORE running so a crash still leaves who pressed what, and the
  // idempotency key is claimed even if the run itself fails.
  await recordAudit({
    action: `PAID_PICKS_MANUAL_${action.toUpperCase()}`,
    actorId: session.user.id, actorEmail: session.user.email ?? null,
    targetType: "paid-picks", detail: { idempotencyKey, quotaBefore, spendCap: VIP_PREMIUM_DAILY_SPEND_CAP }, req,
  });

  if (quotaBefore <= 0)
    return NextResponse.json({ ok: true, message: "Today's paid-pick try limit is already used. Nothing was run, and the quality bar was not moved.", quotaBefore });

  const report = await runVipPremiumGeneration({ authorId: session.user.id, limit: Math.min(quotaBefore, PAID_ADMIN_MAX_ATTEMPTS) });
  const gateResult = await applyVipPremiumGate({ actorId: session.user.id });
  const quotaAfter = await vipPremiumQuotaRemaining().catch(() => null);

  await recordJobRun({
    job: JOB_GENERATE_VIP_PREMIUM, ok: report.ok, ms: Date.now() - startedAt,
    summary: `manual ${action} by admin: claimed ${report.claimed}, succeeded ${report.succeeded}, failed ${report.failed}, published ${gateResult.published.length}, held for admin ${gateResult.heldForAdmin.length}`,
    detail: { ...report, vipPremium: { ...report.vipPremium, published: gateResult.published.length, heldForAdmin: gateResult.heldForAdmin.length }, manualAction: action },
  });
  await recordAudit({
    action: `PAID_PICKS_MANUAL_${action.toUpperCase()}_DONE`,
    actorId: session.user.id, actorEmail: session.user.email ?? null,
    targetType: "paid-picks",
    detail: { idempotencyKey: `${idempotencyKey}:done`, claimed: report.claimed, published: gateResult.published.length, heldForAdmin: gateResult.heldForAdmin.length, quotaBefore, quotaAfter }, req,
  });

  return NextResponse.json({
    ok: report.ok,
    message: report.ok
      ? `Done. Tried ${report.claimed} game(s), published ${gateResult.published.length} paid pick(s)${gateResult.heldForAdmin.length ? `, ${gateResult.heldForAdmin.length} waiting for your decision` : ""}.`
      : `Could not run: ${report.reason ?? "another run is already in progress"}. Nothing was forced through.`,
    claimed: report.claimed, published: gateResult.published.length,
    heldForAdmin: gateResult.heldForAdmin.length, quotaBefore, quotaAfter,
  });
}
