import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { JsonLd, breadcrumbJsonLd, fitMetaDescription } from "@/lib/seo";
import { lagosDayLabel } from "@/lib/lagosDate";
import {
  BOOKMAKER_PAGES,
  bookingFaqs,
  bookmakerPageBySlug,
  bookmakerPagePath,
  faqJsonLd,
  lagosShortDate,
  presentCategoryLabels,
} from "@/lib/bookingCodePages";
import { getPublicBookingCodes, newestCodeUpdate } from "@/lib/publicBookingCodes";
import {
  BookingCodesHeader,
  BookingCodesList,
  BookingCrossLinks,
  BookingFaqSection,
  BookingHowTo,
} from "@/components/BookingCodePageSections";

export const dynamic = "force-dynamic";

export function generateStaticParams() {
  return BOOKMAKER_PAGES.map((b) => ({ bookmaker: b.slug }));
}

export async function generateMetadata({ params }: { params: { bookmaker: string } }): Promise<Metadata> {
  const bookmaker = bookmakerPageBySlug(params.bookmaker);
  if (!bookmaker) return {};
  const codes = await getPublicBookingCodes(bookmaker.id);
  const categories = presentCategoryLabels(codes.map((c) => c.category));
  const description = codes.length
    ? `${codes.length} free ${bookmaker.name} booking ${codes.length === 1 ? "code" : "codes"} for today — ${categories.join(", ")}. Tap to copy, load on ${bookmaker.name}, check the live odds before staking. 18+.`
    : `Free ${bookmaker.name} booking codes for today, refreshed each morning by 5am WAT, with step-by-step instructions for loading a code on ${bookmaker.name}. 18+.`;
  return {
    title: `${bookmaker.name} Booking Codes Today (${lagosShortDate()})`,
    description: fitMetaDescription(description),
    alternates: { canonical: bookmakerPagePath(bookmaker.slug) },
    openGraph: {
      title: `${bookmaker.name} booking codes today`,
      description: fitMetaDescription(description),
      url: bookmakerPagePath(bookmaker.slug),
      type: "website",
    },
  };
}

export default async function BookmakerBookingCodesPage({ params }: { params: { bookmaker: string } }) {
  const bookmaker = bookmakerPageBySlug(params.bookmaker);
  if (!bookmaker) notFound();
  const codes = await getPublicBookingCodes(bookmaker.id);
  const faqs = bookingFaqs(bookmaker.name);
  const path = bookmakerPagePath(bookmaker.slug);
  return (
    <div className="space-y-8">
      <JsonLd
        data={[
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: "Booking codes", path: "/booking-codes" },
            { name: `${bookmaker.name} booking codes`, path },
          ]),
          faqJsonLd(faqs),
        ]}
      />
      <BookingCodesHeader
        kicker={`${bookmaker.name} booking codes`}
        title={`${bookmaker.name} booking codes for today — ${lagosDayLabel()}`}
        intro={`Today's free BetGenius slips as ${bookmaker.name} codes you can load in seconds. Tap a code to copy it, paste it into the booking-code field on ${bookmaker.name}, then check every leg and the live odds — odds can move between publishing and loading, and no code guarantees a result. Fresh codes land by 5am WAT and expired codes are removed automatically.`}
        updatedAt={newestCodeUpdate(codes)}
      />
      <BookingCodesList codes={codes} bookmaker={bookmaker} />
      <BookingHowTo bookmaker={bookmaker} />
      <BookingFaqSection faqs={faqs} />
      <BookingCrossLinks currentSlug={bookmaker.slug} />
    </div>
  );
}
