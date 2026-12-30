import type { Metadata } from "next";
import Link from "next/link";
import { JsonLd, breadcrumbJsonLd } from "@/lib/seo";
import { getPublicBookingArchive } from "@/lib/publicBookingCodes";
import { BookingArchiveList, BookingCodesHeader, BookingCrossLinks } from "@/components/BookingCodePageSections";

export const dynamic = "force-dynamic";

/** Dated archive: past free codes with their legs and, where recorded, the
 * settled result. Kept out of search — it is a record, not a landing page,
 * and an expired code must never read as today's. */
export const metadata: Metadata = {
  title: "Past Booking Codes Archive",
  description: "Dated archive of past free BetGenius booking codes with their selections and settled results where recorded. 18+.",
  alternates: { canonical: "/booking-codes/archive" },
  robots: { index: false, follow: true },
};

export default async function BookingCodesArchivePage() {
  const codes = await getPublicBookingArchive(14);
  return (
    <div className="space-y-8">
      <JsonLd
        data={[
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: "Booking codes", path: "/booking-codes" },
            { name: "Past codes archive", path: "/booking-codes/archive" },
          ]),
        ]}
      />
      <BookingCodesHeader
        kicker="Past booking codes"
        title="Booking codes archive"
        intro="Free codes from the last 14 days, grouped by date, with the selections that were on each slip. Where a result was recorded after full time it is shown as won, lost or void; where none was recorded, it says so plainly. These codes have expired — for a live slip, use today's codes on the hub."
        updatedAt={null}
      />
      <p className="text-sm text-gray-300">
        <Link href="/booking-codes" className="font-semibold text-brand hover:underline">Today&apos;s live booking codes</Link>
      </p>
      <BookingArchiveList codes={codes} />
      <BookingCrossLinks currentSlug={null} />
    </div>
  );
}
