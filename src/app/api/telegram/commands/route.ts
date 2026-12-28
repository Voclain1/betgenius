import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { telegramControlAuth, telegramTargetChannel, telegramTargetConfig } from "@/lib/telegram/control";
import { assessPaidChannel } from "@/lib/paidTelegram";
import { isAllowedPhotoUrl } from "@/lib/telegram/photoUrl";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PreviewBody = z.object({
  // Named server-env target only; never a caller-supplied chat id.
  target: z.enum(["free", "paid"]).default("free"),
  action: z.enum(["send", "sendPhoto", "edit", "delete", "pin", "unpin", "setTitle", "setDescription", "setPhoto"]),
  idempotencyKey: z.string().uuid(),
  text: z.string().min(1).max(4096).optional(),
  messageId: z.number().int().positive().safe().optional(),
  buttons: z.array(z.object({
    label: z.string().min(1).max(40),
    url: z.string().url().startsWith("https://"),
  }).strict()).max(3).optional(),
  card: z.object({
    template: z.enum(["genius", "goals", "best", "banker", "straight", "weekend", "longshot", "midweek", "midweeklongshot", "betday", "paid"]),
    dateLabel: z.string().min(1).max(40),
    picks: z.array(z.object({
      time: z.string().min(1).max(12),
      match: z.string().min(1).max(80),
      pick: z.string().min(1).max(60),
    }).strict()).min(1).max(18),
    crestUrls: z.tuple([
      z.string().url().startsWith("https://media.api-sports.io/"),
      z.string().url().startsWith("https://media.api-sports.io/"),
    ]).optional(),
  }).strict().optional(),
  photoUrl: z.string().url().max(2048).refine(isAllowedPhotoUrl, "photoUrl host is not allowed").optional(),
}).strict().superRefine((value, ctx) => {
  if (value.action === "send" && !value.text?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["text"], message: "Text is required for send" });
  }
  if (value.action === "edit" && (!value.text?.trim() || !value.messageId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["text"], message: "Edit requires text and messageId" });
  }
  if (["delete", "pin", "unpin"].includes(value.action) && !value.messageId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["messageId"], message: "messageId is required" });
  }
  if (value.action === "sendPhoto" && ((!value.card && !value.photoUrl) || !value.text?.trim() || value.text.length > 1024)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["card"], message: "sendPhoto requires card or photoUrl and a caption of 1-1024 characters in text" });
  }
  if (value.action !== "sendPhoto" && value.photoUrl !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["photoUrl"], message: "photoUrl is only used for sendPhoto" });
  }
  if (value.action === "setTitle" && (!value.text?.trim() || value.text.length > 128)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["text"], message: "setTitle requires text of 1-128 characters" });
  }
  if (value.action === "setDescription" && (value.text === undefined || value.text.length > 255)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["text"], message: "setDescription requires text of at most 255 characters" });
  }
  if (["setTitle", "setDescription", "setPhoto"].includes(value.action) && value.messageId !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["messageId"], message: "messageId is not used for profile actions" });
  }
  if (value.action === "setPhoto" && value.text !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["text"], message: "text is not used for setPhoto" });
  }
  // Paid picks card only to paid channel; paid channel photos only paid card.
  // Platinum must never leak to shared VIP+Premium channel.
  if (value.card?.template === "paid" && value.target !== "paid") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["target"], message: "paid card requires paid target" });
  }
  if (value.target === "paid" && value.action === "sendPhoto" && value.card && value.card.template !== "paid") {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["card", "template"], message: "paid channel photos must use paid template" });
  }
  if (value.card?.picks.some((p) => /platinum/i.test(`${p.time} ${p.match} ${p.pick}`))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["card", "picks"], message: "Platinum picks are Premium dashboard only" });
  }
  if (value.action !== "sendPhoto" && value.card !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["card"], message: "card is only used for sendPhoto" });
  }
  if ((value.action === "send" || value.action === "sendPhoto") && value.messageId !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["messageId"], message: "messageId is not used for send" });
  }
  if (["delete", "pin", "unpin"].includes(value.action) && value.text !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["text"], message: "text is not used for this action" });
  }
});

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

function unavailable() {
  return NextResponse.json({ error: "Telegram control is unavailable" }, { status: 503 });
}

export async function POST(request: Request) {
  if (!telegramControlAuth(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let raw: unknown;
  try { raw = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }
  const parsed = PreviewBody.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  let config: ReturnType<typeof telegramTargetConfig>;
  try { config = telegramTargetConfig(parsed.data.target); } catch { return unavailable(); }

  const { idempotencyKey, ...payload } = parsed.data;
  const payloadHash = hashPayload(payload);
  try {
    const command = await prisma.telegramCommand.create({
      data: {
        idempotencyKey,
        action: payload.action,
        payload: payload as any,
        payloadHash,
        channelId: config.channel,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        status: "PREVIEW",
      },
      select: { id: true, action: true, payload: true, payloadHash: true, status: true, expiresAt: true },
    });
    return NextResponse.json({
      commandId: command.id,
      action: command.action,
      preview: command.payload,
      payloadHash: command.payloadHash,
      status: command.status,
      expiresAt: command.expiresAt.toISOString(),
      requiresExplicitApproval: true,
    }, { status: 201 });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      const existing = await prisma.telegramCommand.findUnique({
        where: { idempotencyKey },
        select: { id: true, payloadHash: true, status: true, expiresAt: true },
      });
      if (existing?.payloadHash === payloadHash) {
        return NextResponse.json({ ...existing, duplicateRequest: true });
      }
      return NextResponse.json({ error: "Idempotency key was already used for a different command" }, { status: 409 });
    }
    return NextResponse.json({ error: "Could not create Telegram preview" }, { status: 500 });
  }
}

export async function GET(request: Request) {
  if (!telegramControlAuth(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  if (url.searchParams.get("check") === "paid-channel") {
    // Read-only getChat branding/protection check; sends nothing.
    try {
      const outcome = await telegramTargetChannel("paid").getChat();
      if (outcome.status !== "ok") {
        return NextResponse.json({ target: "paid", reachable: false, status: outcome.status }, { status: 502 });
      }
      return NextResponse.json({ target: "paid", reachable: true, check: assessPaidChannel(outcome.result) });
    } catch { return unavailable(); }
  }
  const rawLimit = Number(url.searchParams.get("limit") ?? "20");
  const take = Number.isInteger(rawLimit) ? Math.max(1, Math.min(rawLimit, 50)) : 20;
  const commands = await prisma.telegramCommand.findMany({
    orderBy: { createdAt: "desc" },
    take,
    select: {
      id: true, action: true, status: true, createdAt: true, approvedAt: true,
      executedAt: true, telegramMessageId: true, errorCode: true, result: true,
    },
  });
  return NextResponse.json({ scope: "bot-managed commands only", commands });
}
