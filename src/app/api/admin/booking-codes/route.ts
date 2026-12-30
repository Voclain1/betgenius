import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { BOOKING_CATEGORIES, normalizeBookingCode } from "@/lib/bookingCodes";
import { Prisma } from "@prisma/client";

async function guard() {
  const s = await getServerSession(authOptions);
  return isAdmin(s?.user.role) ? s : null;
}
export async function GET() {
  if (!(await guard())) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const codes = await prisma.bookingCode.findMany({ orderBy: [{ validFor: "desc" }, { audience: "asc" }], take: 200 });
  return NextResponse.json({ codes });
}
const Leg = z.object({
  fixture: z.string().trim().min(1).max(120),
  market: z.string().trim().min(1).max(80),
  selection: z.string().trim().min(1).max(80),
  kickoffWAT: z.string().trim().min(1).max(40),
  odds: z.number().gt(1).max(1000).optional(),
});
const Create = z.object({
  bookmaker: z.enum(["SPORTYBET", "BET9JA", "BETKING", "1XBET"]),
  code: z.string().min(3).max(40),
  label: z.string().min(1).max(80),
  audience: z.enum(["FREE", "VIP", "PREMIUM"]),
  category: z.enum(BOOKING_CATEGORIES).default("BANKER"),
  totalOdds: z.number().positive().max(10000).nullable().optional(),
  // Legs on the slip; omit to keep existing legs on re-save, null to clear.
  legs: z.array(Leg).max(30).nullable().optional(),
  bookedAt: z.string().datetime().nullable().optional(),
  validFor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expiresAt: z.string().datetime(),
});
export async function POST(req: Request) {
  const s = await guard();
  if (!s) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = Create.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const code = normalizeBookingCode(parsed.data.code);
  if (!code) return NextResponse.json({ error: "Code format not recognised" }, { status: 400 });
  const validFor = new Date(`${parsed.data.validFor}T00:00:00.000Z`);
  const { legs, bookedAt, ...rest } = parsed.data;
  const legsJson = legs === undefined ? undefined : legs === null ? Prisma.DbNull : legs;
  const booked = bookedAt === undefined ? new Date() : bookedAt ? new Date(bookedAt) : null;
  const row = await prisma.bookingCode.upsert({
    where: { bookmaker_audience_category_validFor: { bookmaker: parsed.data.bookmaker, audience: parsed.data.audience, category: parsed.data.category, validFor } },
    create: { ...rest, code, validFor, legsJson, bookedAt: booked, expiresAt: new Date(parsed.data.expiresAt), createdById: s.user.id, active: true },
    update: { code, label: parsed.data.label, totalOdds: parsed.data.totalOdds ?? null, legsJson, bookedAt: booked, expiresAt: new Date(parsed.data.expiresAt), active: true },
  });
  return NextResponse.json({ code: row });
}
const Patch = z.object({
  id: z.string().min(1),
  active: z.boolean().optional(),
  settledResult: z.enum(["WON", "LOST", "VOID"]).nullable().optional(),
}).refine((v) => v.active !== undefined || v.settledResult !== undefined, { message: "Nothing to update" });
export async function PATCH(req: Request) {
  if (!(await guard())) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = Patch.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const row = await prisma.bookingCode.update({
    where: { id: parsed.data.id },
    data: {
      ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
      ...(parsed.data.settledResult !== undefined
        ? { settledResult: parsed.data.settledResult, settledAt: parsed.data.settledResult ? new Date() : null }
        : {}),
    },
  });
  return NextResponse.json({ code: row });
}
