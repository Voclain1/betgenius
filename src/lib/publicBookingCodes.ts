import { prisma } from "@/lib/prisma";
import { BOOKMAKERS } from "@/lib/bookingCodes";
import { PUBLIC_BOOKING_CATEGORIES, PUBLIC_BOOKING_EXCLUDED_CATEGORIES } from "@/lib/bookingCodePages";

export type PublicBookingCode = {
  id: string;
  bookmaker: string;
  code: string;
  category: string;
  totalOdds: number | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * The only read behind the public booking-code pages. FREE audience only,
 * Banker/VIP/Premium categories excluded, active and unexpired — all in the
 * server-side query, so a gated code never reaches the page payload at all.
 * Correct Score codes are ordinary public categories here: a FREE
 * CORRECT_SCORE code appears as soon as one is entered.
 */
export async function getPublicBookingCodes(bookmakerId?: string): Promise<PublicBookingCode[]> {
  const codes = await prisma.bookingCode
    .findMany({
      where: {
        active: true,
        audience: "FREE",
        category: { notIn: [...PUBLIC_BOOKING_EXCLUDED_CATEGORIES] },
        expiresAt: { gt: new Date() },
        ...(bookmakerId ? { bookmaker: bookmakerId } : {}),
      },
      select: {
        id: true,
        bookmaker: true,
        code: true,
        category: true,
        totalOdds: true,
        expiresAt: true,
        createdAt: true,
        updatedAt: true,
      },
    })
    .catch(() => []);
  const categoryRank = (c: string) => {
    const i = (PUBLIC_BOOKING_CATEGORIES as readonly string[]).indexOf(c);
    return i === -1 ? PUBLIC_BOOKING_CATEGORIES.length : i;
  };
  const bookmakerRank = (b: string) => {
    const i = BOOKMAKERS.findIndex((x) => x.id === b);
    return i === -1 ? BOOKMAKERS.length : i;
  };
  return codes.sort(
    (a, b) =>
      categoryRank(a.category) - categoryRank(b.category) ||
      bookmakerRank(a.bookmaker) - bookmakerRank(b.bookmaker),
  );
}

/** Newest update across a set of codes, for the visible "Updated … WAT". */
export function newestCodeUpdate(codes: readonly PublicBookingCode[]): Date | null {
  if (!codes.length) return null;
  return new Date(Math.max(...codes.map((c) => c.updatedAt.getTime())));
}
