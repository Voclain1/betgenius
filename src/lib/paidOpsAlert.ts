import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { lagosDateKey } from "@/lib/lagosDate";
import { PAID_DAY_ALERT_STATUSES } from "@/lib/paidOps";
import { loadPaidOpsSnapshot, type PaidOpsSnapshot } from "@/lib/paidOpsData";
import { loadPaidSupplyForecast, supplyAlertsDue } from "@/lib/paidSupplyForecast";

/**
 * Operational alerts for the paid feeds, by email through the existing Resend
 * integration. No new dependency.
 *
 * OPT-IN: nothing is sent unless PAID_OPS_ALERT_EMAIL names a recipient. Each
 * alert is sent at most once per day and cause (an AppLock row records it),
 * so the three-hourly settle run that triggers it cannot repeat itself.
 * Alerts are for operational failures only; a genuine low-opportunity day is
 * reported on /admin/paid-ops and never alerts.
 */

export type PaidOpsAlert = { key: string; day: string; cause: string; detail: string };

/** Which alerts the snapshot calls for. Pure. Judged on yesterday and today. */
export function paidOpsAlertsDue(s: PaidOpsSnapshot, now: Date, mode: string): PaidOpsAlert[] {
  const today = lagosDateKey(now);
  const out: PaidOpsAlert[] = [];
  for (const d of s.days.slice(-2)) {
    if ((PAID_DAY_ALERT_STATUSES as readonly string[]).includes(d.status)) {
      out.push({ key: `${d.day}:${d.status}`, day: d.day, cause: d.status, detail: d.reasons.join("; ") });
    }
  }
  if (s.paidPassLast24h.runs === 0) out.push({ key: `${today}:PAID_PASS_SILENT`, day: today, cause: "PAID_PASS_SILENT", detail: "The VIP/Premium pass has not run in 24 hours. Check the cron-job.org schedule." });
  if (s.paidPassLast24h.failedRuns >= 3) out.push({ key: `${today}:PAID_PASS_FAILING`, day: today, cause: "PAID_PASS_FAILING", detail: `${s.paidPassLast24h.failedRuns} paid-pass runs failed in 24 hours.` });
  if (mode !== "current" && s.shadow.last24h === 0) out.push({ key: `${today}:SHADOW_LOG_SILENT`, day: today, cause: "SHADOW_LOG_SILENT", detail: "No paid-selection shadow record in 24 hours although shadow mode is on." });
  return out;
}

const LOCK_PREFIX = "paid-ops-alert:";

/** Real inboxes only: a .local address can never receive a warning. */
export function cleanAlertEmails(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.flatMap((v) => (v ?? "").split(",")).map((v) => v.trim().toLowerCase())
    .filter((v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) && !v.endsWith(".local")))];
}

/** Where warnings go: the named inbox, else real admin accounts. */
export async function paidAlertRecipients(): Promise<string[]> {
  const named = cleanAlertEmails([process.env.PAID_OPS_ALERT_EMAIL]);
  if (named.length) return named;
  if ((process.env.PAID_METALS ?? "").trim().toLowerCase() === "off") return [];
  const admins = await prisma.user.findMany({ where: { role: { in: ["ADMIN", "SUPER_ADMIN"] } }, select: { email: true } }).catch(() => []);
  return cleanAlertEmails(admins.map((a) => a.email));
}

/** One plain test warning to the same inboxes. Never throws. */
export async function sendPaidAlertTest(): Promise<{ ok: boolean; to: string[] }> {
  const to = await paidAlertRecipients().catch(() => []);
  if (!to.length) return { ok: false, to };
  const r = await sendEmail({ to: to.join(","), subject: "BetGenius: warning emails are working",
    text: "This is a test. Warning emails about VIP and Premium picks will come to this inbox.\n\nOpen Paid Picks Review in the admin area to decide waiting picks.",
    html: "<p>This is a test. Warning emails about VIP and Premium picks will come to this inbox.</p><p>Open <strong>Paid Picks Review</strong> in the admin area to decide waiting picks.</p>" }).catch(() => ({ delivered: false }));
  return { ok: r.delivered, to };
}

/** Send due alerts once each. Never throws; returns what it did. */
export async function sendPaidOpsAlerts(now: Date = new Date()): Promise<{ sent: string[]; skipped: string | null }> {
  // Metals: admin must be alerted a day ahead, so fall back to admin
  // accounts when PAID_OPS_ALERT_EMAIL is unset instead of staying silent.
  try {
    const to = (await paidAlertRecipients()).join(",");
    if (!to) return { sent: [], skipped: "No warning email inbox is set up" };
    const snapshot = await loadPaidOpsSnapshot(3, now);
    const due = paidOpsAlertsDue(snapshot, now, (process.env.PAID_SELECTION_MODE ?? "shadow").toLowerCase());
    // Day-ahead supply forecast (metals): tomorrow/day-after below target or
    // retained candidates waiting. Failure never blocks ops alerts.
    const forecast = await loadPaidSupplyForecast(now).catch(() => []);
    due.push(...supplyAlertsDue(forecast));
    const sent: string[] = [];
    for (const a of due) {
      const key = `${LOCK_PREFIX}${a.key}`;
      // Claim first: a unique key that already exists means it was sent.
      const claimed = await prisma.appLock
        .create({ data: { key, holder: "paid-ops", acquiredAt: now, expiresAt: new Date(now.getTime() + 14 * 86_400_000) } })
        .then(() => true, () => false);
      if (!claimed) continue;
      const subject = `BetGenius paid feeds: ${a.cause.replace(/_/g, " ").toLowerCase()} (${a.day})`;
      const text = `${a.detail}\n\nOpen Paid Picks Review in the admin area to decide.`;
      const r = await sendEmail({ to, subject, text, html: `<p>${escapeHtml(a.detail)}</p><p>Open <strong>Paid Picks Review</strong> in the admin area to decide.</p>` });
      if (r.delivered) sent.push(a.key);
      else await prisma.appLock.delete({ where: { key } }).catch(() => {}); // let the next run retry
    }
    return { sent, skipped: null };
  } catch (error) {
    console.error("[paid-ops] alert check failed", error);
    return { sent: [], skipped: "ALERT_CHECK_FAILED" };
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
