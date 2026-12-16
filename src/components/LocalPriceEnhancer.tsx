"use client";

import { useEffect } from "react";
import { detectDisplayCurrency, formatDisplay } from "@/lib/localCurrency";

/**
 * Fills the small price lines in server-rendered promo banners with the
 * visitor's local-currency estimate. Lazy-loaded (see StickyPromoLazy
 * pattern in layout) so banners stay zero first-load JS; until it runs,
 * the small line shows the naira price. Prices in banners stay SMALL —
 * never the headline (Voclain, Dec 16, 2026).
 */
export default function LocalPriceEnhancer() {
  useEffect(() => {
    const currency = (() => {
      try {
        const saved = window.localStorage.getItem("display-currency");
        if (saved) return saved;
      } catch { /* blocked */ }
      return detectDisplayCurrency();
    })();
    if (currency === "NGN") return;
    fetch("/api/fx").then((r) => (r.ok ? r.json() : null)).then((j) => {
      const rate = j?.rates?.[currency];
      if (!rate) return;
      document.querySelectorAll<HTMLElement>("[data-local-price]").forEach((el) => {
        const ngn = Number(el.dataset.localPrice);
        if (ngn > 0) el.textContent = `≈ ${formatDisplay(ngn, currency as never, rate)}`;
      });
    }).catch(() => {});
  }, []);
  return null;
}
