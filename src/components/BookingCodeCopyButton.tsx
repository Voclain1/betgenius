"use client";
import { useState } from "react";
import { bookmakerName } from "@/lib/bookingCodes";

/**
 * Tap-to-copy code button for the booking-code pages: the same interaction
 * as the category strips (code on the button, copy icon, tap = copied),
 * sized for a table row. This is the only client JavaScript on those pages.
 */
export function BookingCodeCopyButton({ bookmaker, code }: { bookmaker: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Copy ${bookmakerName(bookmaker)} booking code ${code}`}
      onClick={async () => {
        await navigator.clipboard.writeText(code);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
      className="inline-flex items-center gap-2 rounded-lg bg-[#06351b] px-3 py-2 font-mono text-base font-black tracking-wider text-white ring-1 ring-[#00c853]/50 transition hover:bg-[#0a4a26] active:scale-[.98]"
    >
      {code}
      <span className={copied ? "text-[#f5c518]" : "text-white/60"} aria-hidden="true">
        {copied ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="9" y="9" width="12" height="12" rx="2" />
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
          </svg>
        )}
      </span>
      <span className="sr-only" role="status">{copied ? "Copied" : ""}</span>
    </button>
  );
}
