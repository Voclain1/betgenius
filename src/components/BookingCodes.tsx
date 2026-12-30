"use client";
import { useState } from "react";
import { bookmakerName, bookingShareText, displayTotalOdds, firstKickoffLabel, type BookingLeg } from "@/lib/bookingCodes";
export type BookingCodeView = {
  id: string; bookmaker: string; code: string; label: string; audience: string;
  totalOdds: number | null; legs?: BookingLeg[]; bookedAt?: string | null;
};

const CopyIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);
const CheckIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

const bookedLabel = (iso?: string | null) =>
  iso ? `${new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso))} WAT` : null;

/** Flashy booking-code strip (Voclain, 29 Dec 2026): sits at the top, just
 * before the first tip. One card per bookmaker — the code itself is on the
 * button with a copy icon, no "Copy code" words. Tap = copied. Legs count,
 * total odds, booked time and first kick-off sit under the code; selections
 * expand in place. Compact (homepage) stays half-size. */
export function BookingCodes({ codes, compact = false }: { codes: BookingCodeView[]; compact?: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [shared, setShared] = useState<string | null>(null);
  if (!codes.length) return null;
  const label = codes[0]?.label;
  const flash = (set: (v: string | null) => void, id: string) => { set(id); setTimeout(() => set(null), 2000); };
  return (
    <section aria-label="Booking codes" className={`relative overflow-hidden rounded-xl bg-gradient-to-r from-[#04150b] via-[#06351b] to-[#04150b] shadow-[0_0_0_1px_rgba(0,200,83,.45),0_10px_36px_rgba(0,200,83,.22)] ${compact ? "p-2" : "p-2.5"}`}>
      <div className="pointer-events-none absolute -right-10 -top-14 h-40 w-40 rounded-full bg-[#00c853]/25 blur-3xl" aria-hidden="true" />
      <div className="pointer-events-none absolute -left-8 -bottom-16 h-36 w-36 rounded-full bg-[#f5c518]/20 blur-3xl" aria-hidden="true" />
      <div className="relative flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className={`font-black uppercase tracking-wide text-white ${compact ? "text-xs" : "text-[13px]"}`}>
          <span className="text-[#f5c518]">★</span> {label ? `${label} booking codes` : "Booking codes for today"}
        </h2>
        <p className="text-[11px] font-semibold text-white/70">{compact ? "Tap to copy · 18+" : "Tap a code to copy · load it on that bookmaker · odds can move · 18+"}</p>
      </div>
      <div className={`relative grid grid-cols-1 min-[420px]:grid-cols-2 ${compact ? "mt-1.5 gap-1.5 sm:grid-cols-4" : "mt-2 gap-2 sm:grid-cols-4"}`}>
        {codes.map((c) => {
          const legs = c.legs ?? [];
          const total = displayTotalOdds(c.totalOdds, legs);
          const booked = bookedLabel(c.bookedAt);
          const meta = [
            legs.length ? `${legs.length} ${legs.length === 1 ? "leg" : "legs"}` : null,
            firstKickoffLabel(legs) ? `first ${firstKickoffLabel(legs)} WAT` : null,
            booked ? `booked ${booked}` : null,
          ].filter(Boolean).join(" · ");
          return (
            <div key={c.id} className="min-w-0 rounded-xl bg-white/[.07] ring-1 ring-white/15 backdrop-blur">
              <button
                type="button"
                aria-label={`Copy ${bookmakerName(c.bookmaker)} booking code ${c.code}`}
                onClick={async () => { await navigator.clipboard.writeText(c.code); flash(setCopied, c.id); }}
                className={`group block w-full text-left transition hover:bg-[#00c853]/20 active:scale-[.98] ${compact ? "px-2 py-1.5" : "px-2.5 py-1.5"}`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-[10px] font-black uppercase tracking-widest text-[#7dffb0]">
                    {bookmakerName(c.bookmaker)}{c.audience !== "FREE" ? ` · ${c.audience}` : ""}
                  </span>
                  <span className={copied === c.id ? "text-[#f5c518]" : "text-white/60 transition group-hover:text-white"}>
                    {copied === c.id ? <CheckIcon /> : <CopyIcon />}
                  </span>
                </span>
                <span className="mt-0.5 flex items-baseline justify-between gap-2">
                  <span className={`truncate font-mono font-black tracking-wider text-white ${compact ? "text-sm" : "text-base"}`}>{c.code}</span>
                  {total ? <span className="shrink-0 text-[11px] font-black text-[#f5c518]">{total.toFixed(2)}</span> : null}
                </span>
                {meta ? <span className="mt-0.5 block truncate text-[10px] font-semibold text-white/65">{meta}</span> : null}
              </button>
              {(legs.length > 0 || !compact) && (
                <div className={`flex items-start justify-between gap-2 border-t border-white/10 ${compact ? "px-2 py-1" : "px-2.5 py-1.5"}`}>
                  {legs.length ? (
                    <details className="min-w-0 flex-1">
                      <summary className="cursor-pointer text-[11px] font-bold text-[#7dffb0]">See selections</summary>
                      <ul className="mt-1 space-y-1">
                        {legs.map((leg, i) => (
                          <li key={i} className="text-[11px] leading-snug text-white/85">
                            <span className="font-bold text-white">{leg.fixture}</span>
                            <span className="block text-white/65">{leg.market} · {leg.selection}{leg.odds ? ` · ${leg.odds.toFixed(2)}` : ""} · {leg.kickoffWAT} WAT</span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : <span />}
                  <button
                    type="button"
                    aria-label={`Copy share text for ${bookmakerName(c.bookmaker)} ${c.label} code`}
                    onClick={async () => {
                      await navigator.clipboard.writeText(bookingShareText({ label: c.label, bookmaker: c.bookmaker, code: c.code, totalOdds: c.totalOdds, legs, bookedLabel: booked }));
                      flash(setShared, c.id);
                    }}
                    className="shrink-0 text-[11px] font-bold text-white/70 transition hover:text-white"
                  >
                    {shared === c.id ? "Copied" : "Share"}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
