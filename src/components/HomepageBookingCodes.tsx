import { prisma } from "@/lib/prisma";
import { bookingCategoryLabel, HOMEPAGE_CODE_POOL, parseBookingLegs, pickHomepageCodeCategories } from "@/lib/bookingCodes";
import { BookingCodes } from "@/components/BookingCodes";

/** Homepage booking codes (Voclain, 29 Dec 2026): compact strips, smaller
 * than the category-page strip. Genius codes below the Genius excerpt;
 * two rotating categories below the Featured excerpt. Free codes only —
 * Banker stays behind its free account, VIP/Premium stay paid. */
async function liveCodes(categories: readonly string[]) {
  return prisma.bookingCode.findMany({
    where: { active: true, category: { in: [...categories] }, audience: "FREE", expiresAt: { gt: new Date() } },
    orderBy: { bookmaker: "asc" },
    select: { id: true, bookmaker: true, code: true, label: true, audience: true, totalOdds: true, category: true, legsJson: true, bookedAt: true },
  }).catch(() => []);
}

const toView = (c: Awaited<ReturnType<typeof liveCodes>>[number], category: string) => ({
  ...c, legs: parseBookingLegs(c.legsJson), bookedAt: c.bookedAt?.toISOString() ?? null,
  label: bookingCategoryLabel(category),
});

export async function HomepageGeniusCodes() {
  const codes = await liveCodes(["GENIUS"]);
  if (!codes.length) return null;
  return (
    <div className="mt-4">
      <BookingCodes compact codes={codes.map((c) => toView(c, "GENIUS"))} />
    </div>
  );
}

export async function HomepageFeaturedCodes() {
  const codes = await liveCodes(HOMEPAGE_CODE_POOL);
  if (!codes.length) return null;
  const dateKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
  const picked = pickHomepageCodeCategories(dateKey, [...new Set(codes.map((c) => c.category))]);
  if (!picked.length) return null;
  return (
    <div className="mt-4 grid gap-3">
      {picked.map((category) => (
        <BookingCodes
          key={category}
          compact
          codes={codes.filter((c) => c.category === category).map((c) => toView(c, category))}
        />
      ))}
    </div>
  );
}
