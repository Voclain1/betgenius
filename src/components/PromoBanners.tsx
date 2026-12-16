"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { PLAN_PRICING, formatNgn } from "@/lib/pricing";
import { useDisplayCurrency } from "@/components/CurrencySwitcher";
import { trackEvent } from "@/lib/clientAnalytics";

/**
 * VIP/Premium promotion across the site — not just the header.
 *
 * Tier-aware: guests and free accounts see both plans, VIP sees the
 * Premium upgrade, Premium sees nothing (never sell someone what they
 * already have). Prices come from lib/pricing and speak the visitor's
 * display currency, same setting as the pricing page and signup modal.
 * Copy stays honest: analysis, never guaranteed outcomes.
 */
function usePromoTier() {
  const { data, status } = useSession();
  const tier = (data?.user as { tier?: string } | undefined)?.tier;
  return { status, tier, show: status !== "loading" && tier !== "PREMIUM", vipOnly: tier === "VIP" };
}

export function PromoBanner({ placement, variant = "inline" }: { placement: string; variant?: "inline" | "hero" }) {
  const { show, vipOnly } = usePromoTier();
  const { currency, localEstimate } = useDisplayCurrency();
  if (!show) return null;
  const vipPrice = localEstimate(PLAN_PRICING.VIP.ngn) ?? formatNgn(PLAN_PRICING.VIP.ngn);
  const premiumPrice = localEstimate(PLAN_PRICING.PREMIUM.ngn) ?? formatNgn(PLAN_PRICING.PREMIUM.ngn);
  const click = (plan: string) => trackEvent("promo_cta_click", { placement, plan });
  return (
    <section
      aria-label={vipOnly ? "Upgrade to Premium" : "VIP and Premium plans"}
      className={`brand-surface overflow-hidden rounded-3xl px-5 shadow-xl sm:px-8 ${variant === "hero" ? "py-8 text-center" : "py-6"}`}
    >
      <p className="text-xs font-bold uppercase tracking-widest text-brand">
        {vipOnly ? "◆ Go Premium" : "★ VIP · ◆ Premium"}
      </p>
      <h2 className={`mt-2 font-extrabold leading-tight text-gray-100 ${variant === "hero" ? "mx-auto max-w-2xl text-2xl sm:text-3xl" : "text-xl sm:text-2xl"}`}>
        {vipOnly
          ? "Premium tips, deep previews and priority support"
          : "Unlock the picks free accounts can't see"}
      </h2>
      <p className={`mt-2 text-sm leading-6 text-gray-300 ${variant === "hero" ? "mx-auto max-w-xl" : "max-w-2xl"}`}>
        {vipOnly
          ? `Everything in VIP, plus Premium-only tips and deep match previews — ${premiumPrice} for 30 days, no auto-renewal.`
          : `VIP-only predictions, Bet Builder and StatsPad from ${vipPrice} for 30 days. Premium adds deep previews and priority support for ${premiumPrice}. Pay by card, bank transfer${currency !== "NGN" ? ` or ${currency} mobile money` : ", OPay or mobile money"} — no auto-renewal.`}
      </p>
      <div className={`mt-4 flex flex-wrap gap-3 ${variant === "hero" ? "justify-center" : ""}`}>
        {!vipOnly && (
          <Link href="/pricing" onClick={() => click("VIP")} className="btn justify-center bg-vip px-5 py-2.5 font-bold text-black hover:opacity-90">
            Get VIP · {vipPrice}
          </Link>
        )}
        <Link href="/pricing" onClick={() => click("PREMIUM")} className="btn justify-center bg-premium px-5 py-2.5 font-bold text-white hover:opacity-90">
          {vipOnly ? `Upgrade to Premium · ${premiumPrice}` : `Get Premium · ${premiumPrice}`}
        </Link>
      </div>
      <p className="mt-3 text-xs text-gray-500">Paid access provides analysis; it does not guarantee that any prediction will win. 18+.</p>
    </section>
  );
}

const EXCLUDED = ["/pricing", "/login", "/register", "/pay", "/forgot-password", "/reset-password"];

/**
 * Sitewide placements mounted in the public layout: a full banner above
 * the footer on every page, plus a dismissible sticky bar on phones
 * (remembered for 7 days). Excluded where a banner would fight the page's
 * own job — pricing itself, auth, and payment screens.
 */
export function SitewidePromo() {
  const pathname = usePathname() ?? "";
  const { show, vipOnly } = usePromoTier();
  const { localEstimate } = useDisplayCurrency();
  const [sticky, setSticky] = useState(false);
  useEffect(() => {
    try {
      const until = Number(window.localStorage.getItem("promo-sticky-dismissed") ?? 0);
      setSticky(Date.now() > until);
    } catch { setSticky(true); }
  }, []);
  if (EXCLUDED.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return null;
  const price = vipOnly
    ? localEstimate(PLAN_PRICING.PREMIUM.ngn) ?? formatNgn(PLAN_PRICING.PREMIUM.ngn)
    : localEstimate(PLAN_PRICING.VIP.ngn) ?? formatNgn(PLAN_PRICING.VIP.ngn);
  return (
    <>
      <div className="mx-auto max-w-7xl px-4 pb-2">
        <PromoBanner placement="sitewide-footer" />
      </div>
      {show && sticky && (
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
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
}
