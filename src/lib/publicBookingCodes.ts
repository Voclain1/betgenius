import { prisma } from "@/lib/prisma";
import { BOOKMAKERS, parseBookingLegs, type BookingLeg } from "@/lib/bookingCodes";
import { PUBLIC_BOOKING_CATEGORIES, PUBLIC_BOOKING_EXCLUDED_CATEGORIES } from "@/lib/bookingCodePages";

export type PublicBookingCode = {
  id: string;
  bookmaker: string;
  code: string;
  category: string;
  totalOdds: number | null;
  legs: BookingLeg[];
  bookedAt: Date | null;
  validFor: Date;
  settledResult: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

const PUBLIC_SELECT = {
  id: true, bookmaker: true, code: true, category: true, totalOdds: true,
  legsJson: true, bookedAt: true, validFor: true, settledResult: true,
  expiresAt: true, createdAt: true, updatedAt: true,
} as const;

type PublicRow = Omit<PublicBookingCode, "legs"> & { legsJson: unknown };
const toPublic = ({ legsJson, ...row }: PublicRow): PublicBookingCode => ({ ...row, legs: parseBookingLegs(legsJson) });
const categoryRank = (c: string) => { const i = (PUBLIC_BOOKING_CATEGORIES as readonly string[]).indexOf(c); return i === -1 ? PUBLIC_BOOKING_CATEGORIES.length : i; };
const bookmakerRank = (b: string) => { const i = BOOKMAKERS.findIndex((x) => x.id === b); return i === -1 ? BOOKMAKERS.length : i; };
const byCategoryThenBookmaker = (a: PublicBookingCode, b: PublicBookingCode) =>
  categoryRank(a.category) - categoryRank(b.category) || bookmakerRank(a.bookmaker) - bookmakerRank(b.bookmaker);

/**
 * The only read behind the public booking-code pages. FREE audience only,
 * Banker/VIP/Premium categories excluded, active and unexpired — all in the
 * server-side query, so a gated code never reaches the page payload at all.
 * Correct Score codes are ordinary public categories here: a FREE
 * CORRECT_SCORE code appears as soon as one is entered.
 */
export async function getPublicBookingCodes(bookmakerId?: string): Promise<PublicBookingCode[]> {
  const codes = await prisma.bookingCode.findMany({
    where: {
      active: true,
      audience: "FREE",
      category: { notIn: [...PUBLIC_BOOKING_EXCLUDED_CATEGORIES] },
      expiresAt: { gt: new Date() },
      ...(bookmakerId ? { bookmaker: bookmakerId } : {}),
    },
    select: PUBLIC_SELECT,
  }).catch(() => []);
  return codes.map(toPublic).sort(byCategoryThenBookmaker);
}

/**
 * Dated archive of past public codes (last 14 days): same FREE-only,
 * no-Banker/VIP/Premium filter as the live pages. A settled result shows
 * only where admin recorded one — never inferred.
 */
export async function getPublicBookingArchive(days = 14): Promise<PublicBookingCode[]> {
  const lagosToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const codes = await prisma.bookingCode.findMany({
    where: {
      audience: "FREE",
      category: { notIn: [...PUBLIC_BOOKING_EXCLUDED_CATEGORIES] },
      validFor: { gte: new Date(Date.now() - days * 24 * 60 * 60_000), lt: new Date(`${lagosToday}T00:00:00.000Z`) },
    },
    select: PUBLIC_SELECT,
    orderBy: [{ validFor: "desc" }],
    take: 300,
  }).catch(() => []);
  return codes.map(toPublic).sort((a, b) => b.validFor.getTime() - a.validFor.getTime() || byCategoryThenBookmaker(a, b));
}

export type GatedBookingCode = {
  id: string; bookmaker: string; category: string; totalOdds: number | null;
  legsCount: number; bookedAt: Date | null;
  /** Present only when entitled; otherwise null and neither the code nor its
   * selections leave the server. */
  code: string | null; legs: BookingLeg[]; gate: "BANKER" | "VIP" | "PREMIUM";
};

/**
 * Banker / VIP / Premium codes for the hub grid: existence (bookmaker, legs
 * count, total odds, booked time) shows to everyone; code + selections only
 * for an entitled viewer — Banker any signed-in account, VIP active
 * VIP/Premium, Premium active Premium, admin all. Entitlement is resolved
 * by the caller from the database, never from a token claim.
 */
export async function getGatedBookingCodes(viewer: {
  signedIn: boolean; tier: string | null | undefined; status: string | null | undefined; isAdmin: boolean;
}): Promise<GatedBookingCode[]> {
  const entitled = (category: string) =>
    viewer.isAdmin ||
    (category === "BANKER" && viewer.signedIn) ||
    (category === "VIP" && viewer.status === "ACTIVE" && (viewer.tier === "VIP" || viewer.tier === "PREMIUM")) ||
    (category === "PREMIUM" && viewer.status === "ACTIVE" && viewer.tier === "PREMIUM");
  const rows = await prisma.bookingCode.findMany({
    where: { active: true, category: { in: [...PUBLIC_BOOKING_EXCLUDED_CATEGORIES] }, expiresAt: { gt: new Date() } },
    select: { ...PUBLIC_SELECT, audience: true },
  }).catch(() => []);
  return rows
    .filter((r) => r.audience === r.category || (r.category === "BANKER" && r.audience === "FREE"))
    .map((r) => {
      const legs = parseBookingLegs(r.legsJson);
      const open = entitled(r.category);
      return {
        id: r.id, bookmaker: r.bookmaker, category: r.category, totalOdds: r.totalOdds,
        legsCount: legs.length, bookedAt: r.bookedAt,
        code: open ? r.code : null, legs: open ? legs : [],
        gate: r.category as GatedBookingCode["gate"],
      };
    })
    .sort((a, b) => a.category.localeCompare(b.category) || bookmakerRank(a.bookmaker) - bookmakerRank(b.bookmaker));
}

/** Newest update across a set of codes, for the visible "Updated … WAT". */
export function newestCodeUpdate(codes: readonly PublicBookingCode[]): Date | null {
  if (!codes.length) return null;
  return new Date(Math.max(...codes.map((c) => c.updatedAt.getTime())));
}
