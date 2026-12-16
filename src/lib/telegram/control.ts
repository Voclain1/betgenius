import { timingSafeEqual } from "node:crypto";
import { TelegramChannel } from "@/lib/telegram/channel";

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
