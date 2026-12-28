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
export const PAID_TELEGRAM_CHANNEL_DESCRIPTION =
  "Private channel for active BetGenius members. Daily VIP picks: Gold best quality, Silver more games, Bronze bigger risk. Premium exclusive picks stay on the dashboard - log in to get them, they are not posted here. Please do not share. 18+. No pick is a guarantee.";

const CHANNEL_ID_RE = /^-100\d{6,}$/;
export function isPaidTelegramChannelId(v: string|null|undefined): v is string {
  return typeof v === "string" && CHANNEL_ID_RE.test(v.trim());
}
/** Numeric paid channel id from server env only; null = paid posting off. */
export function paidTelegramChannelId(env: Record<string,string|undefined> = process.env): string|null {
  const raw = env.PAID_TELEGRAM_CHANNEL_ID?.trim();
  return isPaidTelegramChannelId(raw) ? raw : null;
}

export type PaidChannelCheck = {
  ok: boolean; isChannel: boolean; protectedContent: boolean;
  titleMatches: boolean; descriptionMatches: boolean; hasPhoto: boolean;
  manual: string[];
};
/** Assess getChat result. Bot API cannot set has_protected_content or
 *  invite-link approval — those stay manual in Telegram settings. */
export function assessPaidChannel(chat: unknown): PaidChannelCheck {
  const c = (chat && typeof chat === "object" ? chat : {}) as Record<string, unknown>;
  const isChannel = c.type === "channel";
  const protectedContent = c.has_protected_content === true;
  const titleMatches = c.title === PAID_TELEGRAM_CHANNEL_NAME;
  const descriptionMatches = c.description === PAID_TELEGRAM_CHANNEL_DESCRIPTION;
  const hasPhoto = Boolean(c.photo && typeof c.photo === "object");
  const manual: string[] = [];
  if (!protectedContent) manual.push("Channel settings > Restrict saving content: ON (blocks forwarding/saving; screenshots blocked on Android, not guaranteed on iOS/desktop)");
  manual.push("Invite links > Request admin approval: ON (Bot API cannot set this)");
  if (!titleMatches) manual.push(`Set title to "${PAID_TELEGRAM_CHANNEL_NAME}" (or approve setTitle preview)`);
  if (!descriptionMatches) manual.push("Set branded description (or approve setDescription preview)");
  if (!hasPhoto) manual.push("Set BetGenius logo photo (or approve setPhoto preview)");
  return { ok: isChannel && protectedContent && titleMatches && descriptionMatches && hasPhoto,
    isChannel, protectedContent, titleMatches, descriptionMatches, hasPhoto, manual };
}
