import type { Metadata } from "next";
import Link from "next/link";
import { JsonLd, breadcrumbJsonLd, fitMetaDescription } from "@/lib/seo";
import { lagosDayLabel } from "@/lib/lagosDate";
import {
  BOOKMAKER_PAGES,
  bookingFaqs,
  bookmakerPagePath,
  faqJsonLd,
  lagosShortDate,
  presentCategoryLabels,
} from "@/lib/bookingCodePages";
import { getGatedBookingCodes, getPublicBookingCodes, newestCodeUpdate } from "@/lib/publicBookingCodes";
import { getViewerEntitlement } from "@/lib/viewerEntitlement";
import { isAdmin } from "@/lib/access";
import {
  BookingCodesHeader,
  BookingCrossLinks,
  BookingFaqSection,
  BookingHubGrid,
} from "@/components/BookingCodePageSections";

export const dynamic = "force-dynamic";

const PATH = "/booking-codes";

export async function generateMetadata(): Promise<Metadata> {
  const codes = await getPublicBookingCodes();
  const categories = presentCategoryLabels(codes.map((c) => c.category));
  const description = codes.length
    ? `${codes.length} free booking codes for today across SportyBet, Bet9ja, BetKing and 1xBet — ${categories.join(", ")}. Tap to copy, load on your bookmaker, check the odds. 18+.`
    : "Free booking codes for today across SportyBet, Bet9ja, BetKing and 1xBet, refreshed each morning by 5am WAT, with step-by-step loading guides for each bookmaker. 18+.";
  return {
    title: `Free Booking Codes Today (${lagosShortDate()})`,
    description: fitMetaDescription(description),
    alternates: { canonical: PATH },
    openGraph: { title: "Free booking codes today", description: fitMetaDescription(description), url: PATH, type: "website" },
  };
}

export default async function BookingCodesHubPage() {
  const codes = await getPublicBookingCodes();
  const viewer = await getViewerEntitlement();
  const gated = await getGatedBookingCodes({
    signedIn: Boolean(viewer.userId), tier: viewer.tier, status: viewer.status, isAdmin: isAdmin(viewer.role),
  });
  const faqs = bookingFaqs(null);
  return (
    <div className="space-y-8">
      <JsonLd
        data={[
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: "Booking codes", path: PATH },
          ]),
          faqJsonLd(faqs),
        ]}
      />
      <BookingCodesHeader
        kicker="Free booking codes"
        title={`Free booking codes for today — ${lagosDayLabel()}`}
        intro="Today's free BetGenius slips as ready-to-load codes for SportyBet, Bet9ja, BetKing and 1xBet, grouped by category. Tap a code to copy it, load it on that bookmaker, then check every leg and the live odds before you decide on a stake. Codes are refreshed each morning and expired codes are removed — nothing here is yesterday's slip dressed as today's."
        updatedAt={newestCodeUpdate(codes)}
      />

      <nav aria-label="Booking codes by bookmaker" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {BOOKMAKER_PAGES.map((b) => {
          const count = codes.filter((c) => c.bookmaker === b.id).length;
          return (
            <Link
              key={b.slug}
              href={bookmakerPagePath(b.slug)}
              className="rounded-3xl border border-brand-border bg-brand-card p-5 transition hover:border-brand"
            >
              <span className="block text-lg font-black text-gray-100">{b.name} booking codes</span>
              <span className="mt-1 block text-sm text-gray-400">
                {count ? `${count} free ${count === 1 ? "code" : "codes"} live today` : "Loading guide — today's codes land by 5am WAT"}
              </span>
            </Link>
          );
        })}
      </nav>

      <BookingHubGrid codes={codes} gated={gated} />

      <section aria-labelledby="how-loading-works-heading" className="space-y-3">
        <h2 id="how-loading-works-heading" className="text-xl font-black tracking-tight text-gray-100">
          How loading a booking code works
        </h2>
        <p className="text-sm leading-7 text-gray-300">
          A booking code is a short reference to a slip saved on one bookmaker. Copy the code for your bookmaker, paste
          it into the booking-code field in that bookmaker's betslip and load it — the selections appear in your own
          slip. A code only works on the bookmaker that issued it, it carries the selections rather than the prices, and
          loading it stakes nothing: you check the legs, the current odds and the expiry, then choose your own stake or
          walk away. Each bookmaker page above has the exact steps for that site, including{" "}
          <Link href="/booking-codes/sportybet" className="font-semibold text-brand hover:underline">SportyBet</Link>,{" "}
          <Link href="/booking-codes/bet9ja" className="font-semibold text-brand hover:underline">Bet9ja</Link>,{" "}
          <Link href="/booking-codes/betking" className="font-semibold text-brand hover:underline">BetKing</Link> and{" "}
          <Link href="/booking-codes/1xbet" className="font-semibold text-brand hover:underline">1xBet</Link>.
        </p>
      </section>

      <BookingFaqSection faqs={faqs} />
      <BookingCrossLinks currentSlug={null} />
    </div>
  );
}
