"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import { PLAN_PRICING, formatNgn } from "@/lib/pricing";
import { useDisplayCurrency } from "@/components/CurrencySwitcher";
import { trackEvent } from "@/lib/clientAnalytics";

const EXCLUDED = ["/pricing", "/login", "/register", "/pay", "/forgot-password", "/reset-password"];

/**
 * Dismissible phone sticky bar (remembered 7 days), lazy-loaded so it
 * costs no first-load JavaScript. Tier-aware: VIP sees the Premium
 * upgrade, Premium sees nothing. Price speaks the display currency.
 */
export default function StickyPromo() {
  const pathname = usePathname() ?? "";
  const { data, status } = useSession();
  const { localEstimate } = useDisplayCurrency();
  const [sticky, setSticky] = useState(false);
  useEffect(() => {
    try {
      const until = Number(window.localStorage.getItem("promo-sticky-dismissed") ?? 0);
      setSticky(Date.now() > until);
    } catch { setSticky(true); }
  }, []);
  const tier = (data?.user as { tier?: string } | undefined)?.tier;
  if (status === "loading" || tier === "PREMIUM" || !sticky) return null;
  if (EXCLUDED.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;
  const vipOnly = tier === "VIP";
  const price = vipOnly
    ? localEstimate(PLAN_PRICING.PREMIUM.ngn) ?? formatNgn(PLAN_PRICING.PREMIUM.ngn)
    : localEstimate(PLAN_PRICING.VIP.ngn) ?? formatNgn(PLAN_PRICING.VIP.ngn);
  return (
    <div className="fixed inset-x-3 bottom-3 z-40 flex items-center gap-3 rounded-2xl border border-brand-border bg-brand-card/95 px-4 py-3 shadow-2xl backdrop-blur sm:hidden">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-gray-100">{vipOnly ? "◆ Go Premium" : "★ Unlock VIP picks"}</p>
        <p className="text-xs text-gray-400">From {price} / 30 days · no auto-renewal</p>
      </div>
      <Link
        href="/pricing"
        onClick={() => trackEvent("promo_cta_click", { placement: "sticky-mobile", plan: vipOnly ? "PREMIUM" : "VIP" })}
        className={`btn shrink-0 px-4 py-2 text-sm font-bold ${vipOnly ? "bg-premium text-white" : "bg-vip text-black"}`}
      >
        {vipOnly ? "Upgrade" : "Get VIP"}
      </Link>
      <button
        type="button"
        aria-label="Dismiss"
        className="shrink-0 rounded-md p-1 text-gray-500"
        onClick={() => {
          setSticky(false);
          try { window.localStorage.setItem("promo-sticky-dismissed", String(Date.now() + 7 * 24 * 3600 * 1000)); } catch { /* blocked */ }
        }}
      >
        ✕
      </button>
    </div>
  );
}
