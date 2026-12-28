"use client";
import { useState } from "react";
import { bookmakerName } from "@/lib/bookingCodes";
export type BookingCodeView = { id: string; bookmaker: string; code: string; label: string; audience: string; totalOdds: number | null };
export function BookingCodes({ codes }: { codes: BookingCodeView[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!codes.length) return null;
  return (
    <section aria-label="Booking codes" className="rounded-2xl border border-brand-border bg-brand-card p-5">
      <h2 className="text-lg font-black">Booking codes for today</h2>
      <p className="mt-1 text-sm text-gray-400">Copy a code, open that bookmaker, and load the code to see the slip. Odds reload live there and can move — check before you place anything. 18+. No pick is a guarantee.</p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        {codes.map((c) => (
          <div key={c.id} className="rounded-xl border border-brand-border p-4">
            <p className="text-sm font-bold">{bookmakerName(c.bookmaker)} <span className="text-brand">· {c.audience}</span></p>
            <p className="mt-1 text-sm text-gray-400">{c.label}{c.totalOdds ? ` · about ${c.totalOdds.toFixed(2)} odds` : ""}</p>
            <p className="mt-2 font-mono text-xl font-black tracking-wider">{c.code}</p>
            <button className="btn btn-primary mt-3 w-full justify-center" onClick={async () => { await navigator.clipboard.writeText(c.code); setCopied(c.id); }}>
              {copied === c.id ? "Copied" : "Copy code"}
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
