import { timingSafeEqual } from "node:crypto";
import { TelegramChannel } from "@/lib/telegram/channel";
import { paidTelegramChannelId } from "@/lib/paidTelegram";

export function telegramControlAuth(request: Request): boolean {
  if (process.env.TELEGRAM_CONTROL_ENABLED !== "true") return false;
  const expected = process.env.TELEGRAM_CONTROL_API_KEY ?? "";
  const authorization = request.headers.get("authorization") ?? "";
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (expected.length < 40 || supplied.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function telegramControlConfig() {
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  const channel = process.env.TELEGRAM_CHANNEL_ID ?? "";
  if (!token || !channel) throw new Error("Telegram server configuration is incomplete");
  return { token, channel };
}

export function telegramChannel() {
  return new TelegramChannel(telegramControlConfig());
}

export type TelegramTarget = "free" | "paid";

/** Destination is server-env only; callers pick a named target, never an id.
 *  Paid fails closed when unset or identical to the free channel. */
export function telegramTargetConfig(target: TelegramTarget) {
  const base = telegramControlConfig();
  if (target === "free") return { ...base, protectContent: false };
  const channel = paidTelegramChannelId();
  if (!channel || channel === base.channel) {
    throw new Error("Paid Telegram channel is not configured");
  }
  return { token: base.token, channel, protectContent: true };
}

export function telegramTargetChannel(target: TelegramTarget) {
  return new TelegramChannel(telegramTargetConfig(target));
}
