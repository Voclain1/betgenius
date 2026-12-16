"use client";

import { useEffect, useState } from "react";
import {
  DISPLAY_CURRENCIES, detectDisplayCurrency, formatDisplay, type DisplayCurrency,
} from "@/lib/localCurrency";

/**
 * One currency setting for every price surface (pricing page, signup
 * modal): auto-detected, manually switchable, remembered across visits.
 * Display-only — the charge stays the naira price and Bachs shows the
 * final converted amount at checkout.
 */
export function useDisplayCurrency() {
  const [currency, setCurrencyState] = useState<DisplayCurrency>("NGN");
  const [rates, setRates] = useState<Record<string, number>>({});
  useEffect(() => {
    let saved: string | null = null;
    try { saved = window.localStorage.getItem("display-currency"); } catch { /* blocked */ }
    setCurrencyState(saved && DISPLAY_CURRENCIES.some((c) => c.code === saved)
      ? (saved as DisplayCurrency)
      : detectDisplayCurrency());
    fetch("/api/fx").then((r) => (r.ok ? r.json() : null))
      .then((j: { rates?: Record<string, number> } | null) => { if (j?.rates) setRates(j.rates); })
      .catch(() => {});
  }, []);
  const setCurrency = (code: DisplayCurrency) => {
    setCurrencyState(code);
    try { window.localStorage.setItem("display-currency", code); } catch { /* blocked */ }
  };
  const localEstimate = (ngn: number): string | null =>
    currency !== "NGN" && rates[currency] ? `≈ ${formatDisplay(ngn, currency, rates[currency])}` : null;
  return { currency, setCurrency, localEstimate };
}

export function CurrencySwitcher({
  currency, setCurrency, compact = false,
}: {
  currency: DisplayCurrency;
  setCurrency: (code: DisplayCurrency) => void;
  compact?: boolean;
}) {
  return (
    <div className={`flex flex-wrap items-center justify-center gap-2 ${compact ? "text-xs" : "text-sm"} text-gray-200`}>
      <label htmlFor={compact ? "display-currency-modal" : "display-currency"} className="font-bold">
        🌍 Change currency
      </label>
      <select
        id={compact ? "display-currency-modal" : "display-currency"}
        value={currency}
        onChange={(e) => setCurrency(e.target.value as DisplayCurrency)}
        className={`rounded-full border-2 border-brand bg-brand-card font-bold text-gray-100 shadow-lg ${compact ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"}`}
      >
        {DISPLAY_CURRENCIES.map((c) => (
          <option key={c.code} value={c.code}>{c.label}</option>
        ))}
      </select>
      {currency !== "NGN" && (
        <span className="w-full text-center text-xs font-semibold text-brand">
          Pay in {currency} with mobile money at Bachs checkout — no card needed
        </span>
      )}
    </div>
  );
}
