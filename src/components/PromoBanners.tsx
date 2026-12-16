import Link from "next/link";
import { PLAN_PRICING, formatNgn } from "@/lib/pricing";

/**
 * VIP/Premium promotion across the site — not just the header.
 *
 * Deliberately a SERVER component with zero client JavaScript: it mounts
 * in the shared public layout, and a client version (session + currency
 * hooks) pushed five pages over their first-load performance budgets in
 * CI. Prices appear only as a SMALL line, filled in the visitor's
 * local currency by the lazy LocalPriceEnhancer (naira until it runs);
 * never large or prominent (Voclain, Dec 16, 2026). The sticky bar
 * (StickyPromo) is the one client piece and is
 * lazy-loaded. Copy stays honest: analysis, never guaranteed outcomes.
 */
export function PromoBanner({ variant = "inline" }: { placement?: string; variant?: "inline" | "hero" }) {
  return (
    <section
      aria-label="VIP and Premium plans"
      className={`brand-surface overflow-hidden rounded-3xl px-5 shadow-xl sm:px-8 ${variant === "hero" ? "py-8 text-center" : "py-6"}`}
    >
      <p className="text-xs font-bold uppercase tracking-widest text-brand">★ VIP · ◆ Premium</p>
      <h2 className={`mt-2 font-extrabold leading-tight text-gray-100 ${variant === "hero" ? "mx-auto max-w-2xl text-2xl sm:text-3xl" : "text-xl sm:text-2xl"}`}>
        Unlock the picks free accounts can&apos;t see
      </h2>
      <p className={`mt-2 text-sm leading-6 text-gray-300 ${variant === "hero" ? "mx-auto max-w-xl" : "max-w-2xl"}`}>
        VIP-only predictions, Bet Builder and StatsPad for 30 days. Premium adds deep previews and
        priority support. Pay by card, bank transfer, OPay or mobile money — in your local currency
        where available. No auto-renewal.
      </p>
      <div className={`mt-4 flex flex-wrap gap-3 ${variant === "hero" ? "justify-center" : ""}`}>
        <Link href="/pricing" className="btn justify-center bg-vip px-5 py-2.5 font-bold text-black hover:opacity-90">
          Get VIP
        </Link>
        <Link href="/pricing" className="btn justify-center bg-premium px-5 py-2.5 font-bold text-white hover:opacity-90">
          Get Premium
        </Link>
      </div>
      <p className="mt-3 text-xs text-gray-400">
        VIP <span data-local-price={PLAN_PRICING.VIP.ngn}>{formatNgn(PLAN_PRICING.VIP.ngn)}</span>
        {" · "}Premium <span data-local-price={PLAN_PRICING.PREMIUM.ngn}>{formatNgn(PLAN_PRICING.PREMIUM.ngn)}</span>
        {" / 30 days"}
      </p>
      <p className="mt-2 text-xs text-gray-500">Paid access provides analysis; it does not guarantee that any prediction will win. 18+.</p>
    </section>
  );
}

/** Full banner above the footer on every public page. Server-rendered. */
export function SitewidePromo() {
  return (
    <div className="mx-auto max-w-7xl px-4 pb-2">
      <PromoBanner placement="sitewide-footer" />
    </div>
  );
}
