import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { telegramControlAuth, telegramTargetChannel, telegramTargetConfig, type TelegramTarget } from "@/lib/telegram/control";
import { renderCardPng, renderLogoPng, type CardPayload } from "@/lib/telegram/card";
import { fetchPhotoUrl } from "@/lib/telegram/photoUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ApprovalBody = z.object({
  commandId: z.string().min(10).max(64),
  payloadHash: z.string().regex(/^[a-f0-9]{64}$/),
  confirm: z.literal(true),
}).strict();

function canonicalJson(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter((key) => record[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function hashPayload(payload: unknown) {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export async function POST(request: Request) {
  if (!telegramControlAuth(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let raw: unknown;
  try { raw = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const parsed = ApprovalBody.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  // Resolve named target from the previewed payload; destination id is
  // server-env only and must match the channel recorded at preview time.
  const previewed = await prisma.telegramCommand.findUnique({
    where: { id: parsed.data.commandId }, select: { payload: true },
  });
  const target: TelegramTarget =
    (previewed?.payload as { target?: string } | null)?.target === "paid" ? "paid" : "free";
  let config: ReturnType<typeof telegramTargetConfig>;
  try { config = telegramTargetConfig(target); } catch {
    return NextResponse.json({ error: "Telegram control is unavailable" }, { status: 503 });
  }

  const now = new Date();
  const claimed = await prisma.telegramCommand.updateMany({
    where: {
      id: parsed.data.commandId,
      payloadHash: parsed.data.payloadHash,
      channelId: config.channel,
      status: "PREVIEW",
      expiresAt: { gt: now },
    },
    data: { status: "PROCESSING", approvedAt: now },
  });
  if (claimed.count !== 1) {
    const current = await prisma.telegramCommand.findUnique({
      where: { id: parsed.data.commandId },
      select: { status: true, expiresAt: true },
    });
    if (current?.status === "PREVIEW" && current.expiresAt <= now) {
      await prisma.telegramCommand.updateMany({
        where: { id: parsed.data.commandId, status: "PREVIEW" },
        data: { status: "EXPIRED" },
      });
      return NextResponse.json({ error: "Preview expired; create a new preview" }, { status: 410 });
    }
    return NextResponse.json({ error: "Command is missing, expired, targets a different configured channel or was already processed" }, { status: 409 });
  }

  const command = await prisma.telegramCommand.findUnique({ where: { id: parsed.data.commandId } });
  if (!command || command.payloadHash !== parsed.data.payloadHash
      || hashPayload(command.payload) !== command.payloadHash
      || command.channelId !== config.channel) {
    if (command) {
      await prisma.telegramCommand.update({
        where: { id: command.id },
        data: { status: "FAILED", executedAt: new Date(), result: { ok: false, reason: "integrity or destination check failed" } },
      });
    }
    return NextResponse.json({ error: "Command integrity or destination check failed" }, { status: 409 });
  }

  const payload = command.payload as unknown as { target?: TelegramTarget; action: string; text?: string; messageId?: number; card?: CardPayload; photoUrl?: string; buttons?: Array<{ label: string; url: string }> };
  let outcome: Awaited<ReturnType<ReturnType<typeof telegramTargetChannel>["sendText"]>>;
  try {
    const bot = telegramTargetChannel(target);
    switch (payload.action) {
      case "send": outcome = await bot.sendText(payload.text ?? "", payload.buttons); break;
      case "sendPhoto": outcome = await bot.sendPhoto(payload.photoUrl ? await fetchPhotoUrl(payload.photoUrl) : await renderCardPng(payload.card!), payload.text ?? "", payload.buttons); break;
      case "edit": outcome = await bot.editText(payload.messageId!, payload.text ?? ""); break;
      case "delete": outcome = await bot.delete(payload.messageId!); break;
      case "pin": outcome = await bot.pin(payload.messageId!); break;
      case "unpin": outcome = await bot.unpin(payload.messageId!); break;
      case "setTitle": outcome = await bot.setTitle(payload.text ?? ""); break;
      case "setDescription": outcome = await bot.setDescription(payload.text ?? ""); break;
      case "setPhoto": outcome = await bot.setPhoto(await renderLogoPng()); break;
      default:
        await prisma.telegramCommand.update({ where: { id: command.id }, data: { status: "FAILED", executedAt: new Date() } });
        return NextResponse.json({ error: "Unsupported command" }, { status: 400 });
    }
  } catch {
    await prisma.telegramCommand.update({ where: { id: command.id }, data: { status: "FAILED", executedAt: new Date() } });
    return NextResponse.json({ error: "Telegram command could not be prepared" }, { status: 400 });
  }

  if (outcome.status === "ok") {
    const telegramResult = outcome.result as Record<string, unknown>;
    const messageId = typeof telegramResult?.message_id === "number" ? telegramResult.message_id : payload.messageId ?? null;
    await prisma.telegramCommand.update({
      where: { id: command.id },
      data: { status: "SUCCEEDED", executedAt: new Date(), telegramMessageId: messageId, result: { ok: true } },
    });
    return NextResponse.json({ commandId: command.id, status: "SUCCEEDED", telegramMessageId: messageId });
  }

  if (outcome.status === "rejected") {
    await prisma.telegramCommand.update({
      where: { id: command.id },
      data: { status: "FAILED", executedAt: new Date(), errorCode: outcome.code, result: { ok: false, retryAfter: outcome.retryAfter ?? null } },
    });
    return NextResponse.json({ commandId: command.id, status: "FAILED", errorCode: outcome.code }, { status: 502 });
  }

  await prisma.telegramCommand.update({
    where: { id: command.id },
    data: { status: "UNKNOWN", executedAt: new Date(), result: { ok: null, reason: "delivery outcome uncertain; do not retry automatically" } },
  });
  return NextResponse.json({ commandId: command.id, status: "UNKNOWN", message: "Delivery outcome is uncertain. Do not retry automatically." }, { status: 202 });
}
