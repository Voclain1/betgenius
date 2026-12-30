"use client";
import { useState, type ReactNode } from "react";

/**
 * The only client JavaScript in a booking-code strip: tap-to-copy buttons.
 * The strip itself (src/components/BookingCodes.tsx) is a server component —
 * homepage and category pages sit close to their first-load JS budget, so
 * the card markup, legs list and share text are rendered on the server and
 * only these buttons ship to the browser.
 */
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

const flash = (set: (v: boolean) => void) => { set(true); setTimeout(() => set(false), 2000); };

/** Whole-card tap-to-copy; the card contents are server-rendered children,
 * this only adds the click and the copy/check icon swap. */
export function StripCopyButton({ code, ariaLabel, compact, children }: {
  code: string; ariaLabel: string; compact: boolean; children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={async () => { await navigator.clipboard.writeText(code); flash(setCopied); }}
      className={`group relative block w-full text-left transition hover:bg-[#00c853]/20 active:scale-[.98] ${compact ? "px-2 py-1.5" : "px-2.5 py-1.5"}`}
    >
      {children}
      <span className={`absolute top-1.5 ${compact ? "right-2" : "right-2.5"} ${copied ? "text-[#f5c518]" : "text-white/60 transition group-hover:text-white"}`}>
        {copied ? <CheckIcon /> : <CopyIcon />}
      </span>
    </button>
  );
}

/** Copies the server-built share text. */
export function StripShareButton({ text, ariaLabel }: { text: string; ariaLabel: string }) {
  const [shared, setShared] = useState(false);
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={async () => { await navigator.clipboard.writeText(text); flash(setShared); }}
      className="shrink-0 text-[11px] font-bold text-white/70 transition hover:text-white"
    >
      {shared ? "Copied" : "Share"}
    </button>
  );
}
