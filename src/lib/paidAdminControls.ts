/**
 * Admin explicit controls for paid picks (Voclain, 26 Dec 2026): admin may
 * Retry, Fix, and Manually generate — UNLESS it touches the quality gate.
 * These controls only re-run the existing dedicated pass (which warms fresh
 * prices, retries providers through the normal chain, and applies the same
 * gate/metals/floors/books/freshness). They never bypass the gate, never
 * auto-publish Bronze/near-miss picks, and never edit published picks.
 * Pure policy here; the route does auth, audit, cooldown and execution.
 */
export const PAID_ADMIN_ACTIONS = ["generate", "retry", "fix"] as const;
export type PaidAdminAction = (typeof PAID_ADMIN_ACTIONS)[number];

/** One manual run at most every 10 minutes, whatever button was pressed. */
export const PAID_ADMIN_COOLDOWN_MS = 10 * 60_000;
/** A manual run attempts at most this many fixtures (rich-day run limit). */
export const PAID_ADMIN_MAX_ATTEMPTS = 3;

export type PaidAdminRequest = { action: PaidAdminAction; confirm: true; idempotencyKey: string };

export function parsePaidAdminRequest(body: unknown): PaidAdminRequest | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (!PAID_ADMIN_ACTIONS.includes(b.action as PaidAdminAction)) return null;
  if (b.confirm !== true) return null;
  if (typeof b.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(b.idempotencyKey)) return null;
  return { action: b.action as PaidAdminAction, confirm: true, idempotencyKey: b.idempotencyKey };
}

export type PaidAdminHistoryRow = { action: string; createdAt: Date; detail: unknown };

const detailKey = (d: unknown): string | null =>
  d && typeof d === "object" && !Array.isArray(d) && typeof (d as Record<string, unknown>).idempotencyKey === "string"
    ? ((d as Record<string, unknown>).idempotencyKey as string) : null;

/** Replay (same key already ran) or cooldown decision. Pure. */
export function paidAdminGate(
  history: readonly PaidAdminHistoryRow[], key: string, now: Date = new Date(),
): { kind: "replay" } | { kind: "cooldown"; retryAfterSeconds: number } | { kind: "run" } {
  if (history.some((h) => detailKey(h.detail) === key)) return { kind: "replay" };
  const last = history.reduce<number>((m, h) => Math.max(m, h.createdAt.getTime()), 0);
  const wait = last + PAID_ADMIN_COOLDOWN_MS - now.getTime();
  if (last > 0 && wait > 0) return { kind: "cooldown", retryAfterSeconds: Math.ceil(wait / 1000) };
  return { kind: "run" };
}

/** Plain words for the confirm dialog: quota/spend impact, gate untouched. */
export function paidAdminConfirmText(action: PaidAdminAction, quotaRemaining: number, spendCap: number): string {
  const verb = action === "generate" ? "Generate paid picks now" : action === "retry" ? "Retry the paid-pick check" : "Fix what can be fixed and re-check";
  return `${verb}? This tries up to ${PAID_ADMIN_MAX_ATTEMPTS} games and counts toward today's limit (${quotaRemaining} of ${spendCap} tries left today). The quality bar does not move: same checks, same medals. Bronze picks still wait for your decision, and published picks are never changed.`;
}

/** What "Fix" can safely do per stop reason. Gate reasons are never "fixed". */
export function paidAdminFixNote(stoppedLabels: readonly string[]): string {
  const fixable = stoppedLabels.some((l) => /fresh bookmaker price|not analysed|not enough match|waiting to retry/i.test(l));
  return fixable
    ? "Fix refreshes bookmaker prices, re-checks games that were waiting, and retries through the normal route. Games below the paid bar stay out."
    : "Nothing here can be fixed by retrying right now — the games stopped at the quality bar, and that bar does not move. You can still generate now in case prices have changed.";
}
