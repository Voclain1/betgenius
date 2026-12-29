import { prisma } from "@/lib/prisma";
import { isAdmin } from "@/lib/access";
import { getViewerEntitlement } from "@/lib/viewerEntitlement";
import { audiencesForTier } from "@/lib/bookingCodes";
import { BookingCodes } from "@/components/BookingCodes";

/** Server loader for the flashy booking-code strip: audience-filtered
 * server-side (free/logged-out sees Free codes, VIP never Premium codes,
 * expired paid = Free only). Renders nothing when no live code exists. */
export async function BookingCodesStrip() {
  const viewer = await getViewerEntitlement();
  const codes = await prisma.bookingCode.findMany({
    where: { active: true, expiresAt: { gt: new Date() }, audience: { in: audiencesForTier(viewer.status === "ACTIVE" ? viewer.tier : null, isAdmin(viewer.role)) } },
    orderBy: [{ audience: "asc" }, { bookmaker: "asc" }],
    select: { id: true, bookmaker: true, code: true, label: true, audience: true, totalOdds: true },
  }).catch(() => []);
  if (!codes.length) return null;
  return <BookingCodes codes={codes} />;
}
