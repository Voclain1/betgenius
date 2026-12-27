/**
 * Private paid-members Telegram channel invite.
 *
 * SERVER ONLY. The invite link is a bearer secret: anyone holding it can
 * request to join, so it must never be hardcoded (this repo is public),
 * never NEXT_PUBLIC_*, and never rendered for free/anonymous visitors.
 * It lives in PAID_TELEGRAM_INVITE_URL on the host / PROD_ENV_FILE and is
 * preserved across deploys by deploy/ops/merge-rollout-env.py.
 *
 * Callers must gate on active paid access before passing the URL anywhere
 * a browser or an inbox can see it: dashboard paid section, payment
 * confirmation (server-verified activation), receipt + daily-picks email
 * producers (granted / ACTIVE subscribers only).
 */
const INVITE_RE = /^https:\/\/t\.me\/(\+[A-Za-z0-9_-]{8,}|joinchat\/[A-Za-z0-9_-]{8,})$/;

export function isPaidTelegramInviteUrl(value: string | null | undefined): value is string {
  return typeof value === "string" && INVITE_RE.test(value.trim());
}

/** The configured invite, or null when unset/invalid (feature simply off). */
export function paidTelegramInviteUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.PAID_TELEGRAM_INVITE_URL?.trim();
  return isPaidTelegramInviteUrl(raw) ? raw : null;
}

export const PAID_TELEGRAM_CHANNEL_NAME = "BetGenius VIP & Premium";
