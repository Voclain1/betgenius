import Link from "next/link";
import { bookingCategoryLabel, bookingShareText, bookmakerName, displayTotalOdds, firstKickoffLabel, BOOKMAKERS, type BookingLeg } from "@/lib/bookingCodes";
import {
  BOOKMAKER_PAGES,
  PUBLIC_BOOKING_CATEGORIES,
  bookingCategoryPath,
  bookmakerPagePath,
  lagosExpiryLabel,
  lagosTimeLabel,
  type BookmakerPage,
  type BookingFaq,
} from "@/lib/bookingCodePages";
import type { GatedBookingCode, PublicBookingCode } from "@/lib/publicBookingCodes";
import { BookingCodeCopyButton } from "@/components/BookingCodeCopyButton";
import { TELEGRAM_CHANNEL_HANDLE, TELEGRAM_CHANNEL_URL } from "@/lib/telegram";

/** Page header in the category pages' language, without their hero stats. */
export function BookingCodesHeader({
  kicker,
  title,
  intro,
  updatedAt,
}: {
  kicker: string;
  title: string;
  intro: string;
  updatedAt: Date | null;
}) {
  return (
    <header className="brand-surface relative overflow-hidden rounded-3xl border border-brand-border bg-brand-card shadow-[0_20px_60px_-30px_rgba(0,0,0,0.6)]">
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-[radial-gradient(closest-side,rgb(var(--brand)/0.16),transparent)]" />
      <div className="relative space-y-3 p-5 sm:p-8">
        <div className="flex items-center gap-2">
          <span aria-hidden className="h-[3px] w-5 rounded-full bg-brand" />
          <span className="text-[11px] font-bold uppercase tracking-[0.2em] text-brand">{kicker}</span>
        </div>
        <h1 className="text-3xl font-black leading-[1.05] tracking-tight text-gray-100 sm:text-5xl">{title}</h1>
        <p className="max-w-2xl text-sm leading-relaxed text-gray-300 sm:text-base">{intro}</p>
        <p className="text-xs font-semibold text-gray-500">
          {updatedAt ? <>Updated {lagosTimeLabel(updatedAt)} · </> : null}
          Tap a code to copy · odds can move when loaded · 18+
        </p>
      </div>
    </header>
  );
}

export function LegsDetails({ legs }: { legs: BookingLeg[] }) {
  if (!legs.length) return null;
  return (
    <details className="min-w-0">
      <summary className="cursor-pointer text-xs font-bold text-brand">See {legs.length} {legs.length === 1 ? "selection" : "selections"}</summary>
      <ul className="mt-1.5 space-y-1.5">
        {legs.map((leg, i) => (
          <li key={i} className="text-xs leading-snug text-gray-300">
            <span className="font-bold text-gray-100">{leg.fixture}</span>
            <span className="block text-gray-500">{leg.market} · {leg.selection}{leg.odds ? ` · ${leg.odds.toFixed(2)}` : ""} · {leg.kickoffWAT} WAT</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

const bookedMeta = (bookedAt: Date | null) => (bookedAt ? `Booked ${lagosTimeLabel(bookedAt)} · ` : "");
const legsMeta = (legs: BookingLeg[]) =>
  legs.length ? `${legs.length} ${legs.length === 1 ? "leg" : "legs"}${firstKickoffLabel(legs) ? ` · first kick-off ${firstKickoffLabel(legs)} WAT` : ""} · ` : "";

function ShareLinks({ label, bookmaker, code, totalOdds, legs, bookedAt }: {
  label: string; bookmaker: string; code: string; totalOdds: number | null; legs: BookingLeg[]; bookedAt: Date | null;
}) {
  const text = bookingShareText({ label, bookmaker, code, totalOdds, legs, bookedLabel: bookedAt ? lagosTimeLabel(bookedAt) : null });
  return (
    <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"
      className="text-xs font-bold text-brand hover:underline">Share on WhatsApp</a>
  );
}

function CodeRow({ code, showBookmaker }: { code: PublicBookingCode; showBookmaker: boolean }) {
  const categoryPath = bookingCategoryPath(code.category);
  const label = bookingCategoryLabel(code.category);
  const total = displayTotalOdds(code.totalOdds, code.legs);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-1 basis-56">
        {categoryPath ? (
          <Link href={categoryPath} className="font-bold text-gray-100 hover:text-brand hover:underline">{label}</Link>
        ) : (
          <span className="font-bold text-gray-100">{label}</span>
        )}
        <p className="text-xs text-gray-500">
          {showBookmaker ? `${bookmakerName(code.bookmaker)} · ` : ""}
          {legsMeta(code.legs)}
          {total ? `${total.toFixed(2)} total odds when booked · ` : ""}
          {bookedMeta(code.bookedAt)}
          Expires {lagosExpiryLabel(code.expiresAt)}
        </p>
        <div className="mt-1 flex flex-wrap items-start gap-x-4 gap-y-1">
          <LegsDetails legs={code.legs} />
          <ShareLinks label={label} bookmaker={code.bookmaker} code={code.code} totalOdds={code.totalOdds} legs={code.legs} bookedAt={code.bookedAt} />
        </div>
      </div>
      <BookingCodeCopyButton bookmaker={code.bookmaker} code={code.code} />
    </li>
  );
}

/**
 * Today's live free codes. On the hub they are grouped by category; on a
 * bookmaker page they are one list. With no live code the section says so
 * plainly and points at the morning refresh — yesterday's codes are never
 * left standing as today's.
 */
export function BookingCodesList({
  codes,
  bookmaker,
}: {
  codes: PublicBookingCode[];
  bookmaker: BookmakerPage | null;
}) {
  const heading = bookmaker ? `Today's free ${bookmaker.name} codes` : "Today's free booking codes";
  return (
    <section aria-labelledby="today-codes-heading" className="space-y-3">
      <h2 id="today-codes-heading" className="text-xl font-black tracking-tight text-gray-100">
        {heading}
      </h2>
      {codes.length === 0 ? (
        <div className="rounded-3xl border border-brand-border bg-brand-card p-5 sm:p-6">
          <p className="text-sm leading-7 text-gray-300">
            No live free {bookmaker ? `${bookmaker.name} ` : ""}code right now. Today's codes land by 5am WAT each
            morning and expired codes are removed automatically, so nothing stale is shown here. The loading steps
            below work for any code, and the category pages carry today's tips in the meantime — start with{" "}
            <Link href="/predictions/genius" className="font-semibold text-brand hover:underline">Genius tips</Link>,{" "}
            <Link href="/predictions/goals" className="font-semibold text-brand hover:underline">Goals</Link> or{" "}
            <Link href="/predictions/correct-score" className="font-semibold text-brand hover:underline">Correct Score</Link>.
          </p>
        </div>
      ) : bookmaker ? (
        <ul className="divide-y divide-brand-border rounded-3xl border border-brand-border bg-brand-card">
          {codes.map((code) => (
            <CodeRow key={code.id} code={code} showBookmaker={false} />
          ))}
        </ul>
      ) : (
        PUBLIC_BOOKING_CATEGORIES.map((category) => {
          const rows = codes.filter((c) => c.category === category);
          if (!rows.length) return null;
          const path = bookingCategoryPath(category);
          return (
            <div key={category} className="space-y-2">
              <h3 className="text-sm font-black uppercase tracking-wide text-gray-300">
                {path ? (
                  <Link href={path} className="hover:text-brand hover:underline">
                    {bookingCategoryLabel(category)}
                  </Link>
                ) : (
                  bookingCategoryLabel(category)
                )}
              </h3>
              <ul className="divide-y divide-brand-border rounded-3xl border border-brand-border bg-brand-card">
                {rows.map((code) => (
                  <CodeRow key={code.id} code={code} showBookmaker />
                ))}
              </ul>
            </div>
          );
        })
      )}
      {codes.length > 0 && (
        <p className="text-xs leading-5 text-gray-500">
          Odds shown are the total when the code was published; they reload live on the bookmaker and can move. A code
          only loads on the bookmaker named beside it. No code guarantees a result — check every leg before you stake.
        </p>
      )}
    </section>
  );
}

export function BookingHowTo({ bookmaker }: { bookmaker: BookmakerPage }) {
  return (
    <section aria-labelledby="how-to-heading" className="space-y-3">
      <h2 id="how-to-heading" className="text-xl font-black tracking-tight text-gray-100">
        How to load a {bookmaker.name} booking code
      </h2>
      <ol className="list-decimal space-y-2 rounded-3xl border border-brand-border bg-brand-card p-5 pl-10 text-sm leading-7 text-gray-300 sm:p-6 sm:pl-12">
        {bookmaker.loadSteps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="text-sm leading-7 text-gray-300">{bookmaker.loadNote}</p>
    </section>
  );
}

export function BookingFaqSection({ faqs }: { faqs: BookingFaq[] }) {
  return (
    <section aria-labelledby="faq-heading" className="space-y-3">
      <h2 id="faq-heading" className="text-xl font-black tracking-tight text-gray-100">
        Booking code questions
      </h2>
      <div className="divide-y divide-brand-border rounded-3xl border border-brand-border bg-brand-card px-5 sm:px-6">
        {faqs.map((faq) => (
          <div key={faq.question} className="py-4">
            <h3 className="font-bold text-gray-100">{faq.question}</h3>
            <p className="mt-1 text-sm leading-7 text-gray-300">{faq.answer}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Other bookmakers, the hub, key categories and Telegram. */
export function BookingCrossLinks({ currentSlug }: { currentSlug: string | null }) {
  return (
    <section aria-labelledby="more-codes-heading" className="space-y-3">
      <h2 id="more-codes-heading" className="text-xl font-black tracking-tight text-gray-100">
        More free codes and tips
      </h2>
      <div className="flex flex-wrap gap-2">
        {currentSlug !== null && (
          <Link href="/booking-codes" className="rounded-full border border-brand-border bg-brand-card px-4 py-2 text-sm font-bold text-gray-100 hover:text-brand">
            All free booking codes today
          </Link>
        )}
        {BOOKMAKER_PAGES.filter((b) => b.slug !== currentSlug).map((b) => (
          <Link
            key={b.slug}
            href={bookmakerPagePath(b.slug)}
            className="rounded-full border border-brand-border bg-brand-card px-4 py-2 text-sm font-bold text-gray-100 hover:text-brand"
          >
            {b.name} booking codes
          </Link>
        ))}
        <Link href="/predictions/correct-score" className="rounded-full border border-brand-border bg-brand-card px-4 py-2 text-sm font-bold text-gray-100 hover:text-brand">
          Correct Score tips
        </Link>
        <Link href="/predictions/genius" className="rounded-full border border-brand-border bg-brand-card px-4 py-2 text-sm font-bold text-gray-100 hover:text-brand">
          Genius tips
        </Link>
        <Link href="/predictions/goals" className="rounded-full border border-brand-border bg-brand-card px-4 py-2 text-sm font-bold text-gray-100 hover:text-brand">
          Goals tips
        </Link>
        <a
          href={TELEGRAM_CHANNEL_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-full bg-[#229ED9] px-4 py-2 text-sm font-bold text-white hover:opacity-90"
        >
          {TELEGRAM_CHANNEL_HANDLE} on Telegram
        </a>
      </div>
      <p className="text-sm leading-7 text-gray-300">
        <strong className="text-gray-100">18+ only.</strong> Bet responsibly: stake only money you can afford to lose,
        set your limits in advance and never chase losses.{" "}
        <Link href="/responsible-gambling" className="font-semibold text-brand hover:underline">
          Responsible gambling and support
        </Link>
        .
      </p>
    </section>
  );
}

type HubCell = {
  id: string; bookmaker: string; code: string | null; totalOdds: number | null;
  legs: BookingLeg[]; legsCount: number; bookedAt: Date | null; gate: string | null;
};

function HubCellView({ cell, label }: { cell: HubCell | undefined; label: string }) {
  if (!cell) return <div className="min-w-0 rounded-2xl border border-brand-border/60 bg-brand-bg/40 p-3 text-xs text-gray-600">No code today</div>;
  const total = displayTotalOdds(cell.totalOdds, cell.legs);
  return (
    <div className="min-w-0 space-y-1.5 rounded-2xl border border-brand-border bg-brand-card p-3">
      <p className="text-[11px] font-black uppercase tracking-widest text-brand">{bookmakerName(cell.bookmaker)}</p>
      {cell.code ? (
        <BookingCodeCopyButton bookmaker={cell.bookmaker} code={cell.code} />
      ) : (
        <p className="text-sm font-black text-gray-100">
          {cell.gate === "BANKER" ? "Free account unlocks" : `${cell.gate === "VIP" ? "VIP" : "Premium"} members only`}
        </p>
      )}
      <p className="text-xs leading-5 text-gray-500">
        {cell.legsCount ? `${cell.legsCount} ${cell.legsCount === 1 ? "leg" : "legs"} · ` : ""}
        {cell.code && firstKickoffLabel(cell.legs) ? `first kick-off ${firstKickoffLabel(cell.legs)} WAT · ` : ""}
        {total ? `${total.toFixed(2)} total odds · ` : ""}
        {cell.bookedAt ? `booked ${lagosTimeLabel(cell.bookedAt)}` : ""}
      </p>
      {cell.code ? (
        <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
          <LegsDetails legs={cell.legs} />
          <ShareLinks label={label} bookmaker={cell.bookmaker} code={cell.code} totalOdds={cell.totalOdds} legs={cell.legs} bookedAt={cell.bookedAt} />
        </div>
      ) : cell.gate === "BANKER" ? (
        <Link href="/register?callbackUrl=/booking-codes" className="text-xs font-bold text-brand hover:underline">Sign up free</Link>
      ) : (
        <Link href="/pricing" className="text-xs font-bold text-brand hover:underline">See plans</Link>
      )}
    </div>
  );
}

/**
 * Server-rendered category x bookmaker grid for the hub: every category with
 * a live code today, one column per bookmaker (SportyBet, Bet9ja, BetKing,
 * 1xBet). Free codes are public; Banker/VIP/Premium rows show that a code
 * exists, and the code itself only reaches an entitled viewer.
 */
export function BookingHubGrid({ codes, gated }: { codes: PublicBookingCode[]; gated: GatedBookingCode[] }) {
  const rows: { category: string; cells: Map<string, HubCell> }[] = [];
  const rowFor = (category: string) => {
    let row = rows.find((r) => r.category === category);
    if (!row) { row = { category, cells: new Map() }; rows.push(row); }
    return row;
  };
  for (const c of codes) rowFor(c.category).cells.set(c.bookmaker, { ...c, legsCount: c.legs.length, gate: null });
  for (const g of gated) rowFor(g.category).cells.set(g.bookmaker, { ...g });
  const order = [...PUBLIC_BOOKING_CATEGORIES, "BANKER", "VIP", "PREMIUM"];
  rows.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
  if (!rows.length) return <BookingCodesList codes={codes} bookmaker={null} />;
  return (
    <section aria-labelledby="today-codes-heading" className="space-y-5">
      <h2 id="today-codes-heading" className="text-xl font-black tracking-tight text-gray-100">Today&apos;s booking codes by category</h2>
      {rows.map((row) => {
        const label = bookingCategoryLabel(row.category);
        const path = bookingCategoryPath(row.category);
        return (
          <div key={row.category} className="space-y-2">
            <h3 className="text-sm font-black uppercase tracking-wide text-gray-300">
              {path ? <Link href={path} className="hover:text-brand hover:underline">{label}</Link> : label}
              {row.category === "BANKER" ? <span className="ml-2 normal-case text-gray-500">free account</span> : null}
              {(row.category === "VIP" || row.category === "PREMIUM") ? <span className="ml-2 normal-case text-gray-500">members</span> : null}
            </h3>
            <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 lg:grid-cols-4">
              {BOOKMAKERS.map((b) => <HubCellView key={b.id} cell={row.cells.get(b.id)} label={label} />)}
            </div>
          </div>
        );
      })}
      <p className="text-xs leading-5 text-gray-500">
        Odds shown are the total when the code was booked; they reload live on the bookmaker and can move. A code
        only loads on the bookmaker named beside it. No code guarantees a result — check every leg before you stake.{" "}
        <Link href="/booking-codes/archive" className="font-semibold text-brand hover:underline">Past codes archive</Link>
      </p>
    </section>
  );
}

const RESULT_LABEL: Record<string, string> = { WON: "Won", LOST: "Lost", VOID: "Void" };

/** Dated archive of past public codes, newest day first. */
export function BookingArchiveList({ codes }: { codes: PublicBookingCode[] }) {
  if (!codes.length) {
    return (
      <div className="rounded-3xl border border-brand-border bg-brand-card p-5 sm:p-6">
        <p className="text-sm leading-7 text-gray-300">No past free codes in the archive yet. Today&apos;s live codes are on the{" "}
          <Link href="/booking-codes" className="font-semibold text-brand hover:underline">booking codes hub</Link>.</p>
      </div>
    );
  }
  const days = [...new Set(codes.map((c) => c.validFor.toISOString().slice(0, 10)))];
  return (
    <div className="space-y-6">
      {days.map((day) => (
        <section key={day} aria-label={`Codes for ${day}`} className="space-y-2">
          <h2 className="text-sm font-black uppercase tracking-wide text-gray-300">
            {new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${day}T00:00:00.000Z`))}
          </h2>
          <ul className="divide-y divide-brand-border rounded-3xl border border-brand-border bg-brand-card">
            {codes.filter((c) => c.validFor.toISOString().slice(0, 10) === day).map((code) => {
              const total = displayTotalOdds(code.totalOdds, code.legs);
              return (
                <li key={code.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
                  <div className="min-w-0 flex-1 basis-56">
                    <span className="font-bold text-gray-100">{bookingCategoryLabel(code.category)}</span>
                    {code.settledResult && RESULT_LABEL[code.settledResult] ? (
                      <span className={`ml-2 rounded-full px-2 py-0.5 text-[11px] font-black ${code.settledResult === "WON" ? "bg-[#00c853]/20 text-[#7dffb0]" : code.settledResult === "LOST" ? "bg-red-500/15 text-red-300" : "bg-white/10 text-gray-300"}`}>{RESULT_LABEL[code.settledResult]}</span>
                    ) : null}
                    <p className="text-xs text-gray-500">
                      {bookmakerName(code.bookmaker)} · {legsMeta(code.legs)}
                      {total ? `${total.toFixed(2)} total odds when booked · ` : ""}{bookedMeta(code.bookedAt)}
                      {code.settledResult ? "" : "result not recorded"}
                    </p>
                    <LegsDetails legs={code.legs} />
                  </div>
                  <span className="font-mono text-sm font-black tracking-wider text-gray-400">{code.code}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
