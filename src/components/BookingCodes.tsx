"use client";
import { useState } from "react";
import { bookmakerName } from "@/lib/bookingCodes";
export type BookingCodeView = { id: string; bookmaker: string; code: string; label: string; audience: string; totalOdds: number | null };

const CopyIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </svg>
);
const CheckIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

/** Flashy booking-code strip (Voclain, 29 Dec 2026): sits at the top, just
 * before the first tip. One button per bookmaker — the code itself is on
 * the button with a copy icon, no "Copy code" words. Tap = copied. */
export function BookingCodes({ codes, compact = false }: { codes: BookingCodeView[]; compact?: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!codes.length) return null;
  const label = codes[0]?.label;
  return (
    <section aria-label="Booking codes" className={`relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#04150b] via-[#06351b] to-[#04150b] shadow-[0_0_0_1px_rgba(0,200,83,.45),0_10px_36px_rgba(0,200,83,.22)] ${compact ? "p-3" : "p-4 sm:p-5"}`}>
      <div className="pointer-events-none absolute -right-10 -top-14 h-40 w-40 rounded-full bg-[#00c853]/25 blur-3xl" aria-hidden="true" />
      <div className="pointer-events-none absolute -left-8 -bottom-16 h-36 w-36 rounded-full bg-[#f5c518]/20 blur-3xl" aria-hidden="true" />
      <div className="relative flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className={`font-black uppercase tracking-wide text-white ${compact ? "text-sm" : "text-base sm:text-lg"}`}>
          <span className="text-[#f5c518]">★</span> {label ? `${label} booking codes` : "Booking codes for today"}
        </h2>
        <p className="text-xs font-semibold text-white/70">{compact ? "Tap to copy · 18+" : "Tap a code to copy · load it on that bookmaker · odds can move · 18+"}</p>
      </div>
      <div className={`relative grid grid-cols-2 ${compact ? "mt-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" : "mt-3 gap-2.5 lg:grid-cols-4"}`}>
        {codes.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-label={`Copy ${bookmakerName(c.bookmaker)} booking code ${c.code}`}
            onClick={async () => { await navigator.clipboard.writeText(c.code); setCopied(c.id); setTimeout(() => setCopied((v) => (v === c.id ? null : v)), 2000); }}
            className={`group rounded-xl bg-white/[.07] text-left ring-1 ring-white/15 backdrop-blur transition hover:bg-[#00c853]/20 hover:ring-[#00c853]/70 active:scale-[.98] ${compact ? "px-3 py-2" : "px-3.5 py-3"}`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="truncate text-[11px] font-black uppercase tracking-widest text-[#7dffb0]">
                {bookmakerName(c.bookmaker)}{c.audience !== "FREE" ? ` · ${c.audience}` : ""}
              </span>
              <span className={copied === c.id ? "text-[#f5c518]" : "text-white/60 transition group-hover:text-white"}>
                {copied === c.id ? <CheckIcon /> : <CopyIcon />}
              </span>
            </span>
            <span className="mt-1 flex items-baseline justify-between gap-2">
              <span className={`font-mono font-black tracking-wider text-white ${compact ? "text-base sm:text-lg" : "text-xl sm:text-2xl"}`}>{c.code}</span>
              {c.totalOdds ? <span className={`font-black text-[#f5c518] ${compact ? "text-xs" : "text-sm"}`}>{c.totalOdds.toFixed(2)}</span> : null}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
