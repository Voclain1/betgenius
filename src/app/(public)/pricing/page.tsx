"use client";
import { checkoutAnalytics } from "@/lib/checkoutAnalytics";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { PLAN_DURATIONS, PLAN_TIERS, formatNgn, formatUsd, planDurationLabel, priceFor, type PaidTier, type PlanDuration } from "@/lib/pricing";
import { trackEvent } from "@/lib/clientAnalytics";
import { CurrencySwitcher, useDisplayCurrency } from "@/components/CurrencySwitcher";

// Prices AND plan copy come from lib/pricing — the same table the checkout
// charges from, so the page, the post-signup modal and the invoice cannot
// disagree. Tier accents use the vip/premium tokens the nav pills and
// dashboard banner already use.
const tiers = PLAN_TIERS;

type Method = "BACHS" | "PAYSTACK" | "KORAPAY" | "FLUTTERWAVE" | "BANK" | "USDT";

function methodCopy(method: Method, tier: PaidTier, duration: PlanDuration, usdtNetwork: string): { title: string; detail: string } {
  switch (method) {
    case "BACHS":
      return { title: "Bachs", detail: "Pay on Bachs' secure checkout. Unlocks as soon as it's confirmed." };
    case "PAYSTACK":
      return { title: "Paystack", detail: "Pay on Paystack's secure checkout. Unlocks as soon as it's confirmed." };
    case "KORAPAY":
      return { title: "Korapay", detail: "Pay on Korapay's secure checkout, including by bank transfer to a one-time account. Unlocks as soon as it's confirmed." };
    case "FLUTTERWAVE":
      return { title: "Flutterwave", detail: "Pay on Flutterwave's secure checkout. Unlocks as soon as it's confirmed." };
    case "BANK":
      return { title: "Direct bank transfer", detail: `Pay ${formatNgn(priceFor(tier, duration).ngn)} into our registered business account using any banking app. Access unlocks after we verify the transfer.` };
    case "USDT":
      return { title: `USDT (${usdtNetwork})`, detail: `Pay ${formatUsd(priceFor(tier, duration).usd)} in USDT. Unlocks once we confirm, usually within a few hours.` };
  }
}

export default function Pricing() {
  const { data } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const router = useRouter();
  // Which ways to pay are switched on (lib/payments/methods). Nothing is
  // assumed until it loads, so a disabled provider is never offered.
  const [methods, setMethods] = useState<Method[]>([]);
  const [usdtNetwork, setUsdtNetwork] = useState("TRC20");
  const [choosing, setChoosing] = useState<PaidTier | null>(null);
  const [duration, setDuration] = useState<PlanDuration>("30d");
  const { currency, setCurrency, localEstimate } = useDisplayCurrency();
  // Bachs is the main processor: it gets the prominent panel, every other
  // enabled method sits in a closed disclosure below it. If Bachs is ever
  // switched off, the first remaining method takes the prominent slot so
  // the page never dead-ends.
  const primaryMethod: Method | null = methods.includes("BACHS") ? "BACHS" : methods[0] ?? null;
  const alternativeMethods = methods.filter((m) => m !== primaryMethod);

  // The chooser renders below both plan cards; on a phone that is off screen
  // from the VIP button, so bring it into view when it opens.
  useEffect(() => {
    if (choosing) document.getElementById("pay-with")?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [choosing]);

  useEffect(() => {
    fetch("/api/payments/methods")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { methods: Method[]; usdtNetwork: string } | null) => {
        if (j?.methods?.length) setMethods(j.methods);
        if (j?.usdtNetwork) setUsdtNetwork(j.usdtNetwork);
      })
      .catch(() => {});
  }, []);

  // Paystack's "Cancel payment" link returns here (metadata.cancel_action, set
  // by the initialize route). Read after mount rather than via
  // useSearchParams so this static page needs no Suspense boundary. It only
  // changes what is said; nothing about access is read from the URL.
  useEffect(() => {
    setCancelled(new URLSearchParams(window.location.search).get("checkout") === "cancelled");
  }, []);

  // Sends the tier only — the server derives the amount from lib/pricing.
  // Posting an amount from here would let anyone with devtools name their
  // own price.
  // One method: straight to it, as before. Several: ask which.
  const choose = (tier: PaidTier) => {
    if (!data?.user) return (window.location.href = `/login?callbackUrl=${encodeURIComponent(`/pricing#plan-${tier.toLowerCase()}`)}`);
    setErr(null);
    if (!methods.length) return setErr("Payment options are still loading. Try again in a moment.");
    if (methods.length === 1) return void pay(tier, methods[0]);
    setChoosing(tier);
  };

  const pay = async (tier: PaidTier, method: Method) => {
    if (method === "PAYSTACK") return subscribe(tier);
    setBusy(tier);
    setErr(null);
    try {
      const manual = method === "BANK" || method === "USDT";
      const res = await fetch(manual ? "/api/payments/manual" : `/api/payments/${method.toLowerCase()}/initialize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(manual ? { tier, method, duration } : { tier, duration }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to start checkout");
      trackEvent("begin_checkout", checkoutAnalytics(tier, method, duration));
      if (manual) router.push(`/pay/${j.id}`);
      else window.location.href = j.authorization_url;
    } catch (e: any) {
      setErr(e.message);
      setBusy(null);
    }
  };

  const subscribe = async (tier: PaidTier) => {
    if (!data?.user) return (window.location.href = `/login?callbackUrl=${encodeURIComponent(`/pricing#plan-${tier.toLowerCase()}`)}`);
    setBusy(tier);
    setErr(null);
    try {
      const res = await fetch("/api/subscription/initialize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tier, duration }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.formErrors?.[0] || "Failed to initialize");
      trackEvent("begin_checkout", {
        currency: "NGN",
        value: priceFor(tier, duration).ngn,
        items: [{ item_id: `${tier}_${duration}`, item_name: `BetGenius ${tier} ${duration}`, price: priceFor(tier, duration).ngn, quantity: 1 }],
      });
      window.location.href = j.authorization_url;
    } catch (e: any) {
      setErr(e.message);
      setBusy(null);
    }
  };

  return (
    <div className="space-y-8">
      {/* Masthead on the deep brand-green surface the homepage hero and
          footer use, so pricing reads as part of the same house. */}
      <header className="brand-surface overflow-hidden rounded-3xl px-5 py-6 text-center shadow-xl sm:px-10 sm:py-8">
        <p className="text-xs font-bold uppercase tracking-[0.25em] text-brand">BetGenius Access</p>
        <h1 className="mx-auto mt-3 max-w-2xl text-2xl font-extrabold leading-tight text-gray-100 sm:text-4xl">
          Sharper picks. Deeper analysis. One simple price.
        </h1>
        <p className="mx-auto mt-3 max-w-2xl text-sm leading-6 text-gray-300">
          Choose VIP or Premium for 2 weeks, a month, 6 months or a year of additional prediction categories and analysis tools.
          One payment, one access period — no automatic renewal, nothing charged again behind your back.
        </p>
        <ul className="mt-4 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-xs font-semibold text-gray-200">
          <li>✓ 2 weeks to 1 year</li>
          <li>✓ No automatic renewal</li>
          <li>✓ Secure checkout</li>
          <li>✓ Unlocks on confirmation</li>
        </ul>
        <div className="mt-5">
          <CurrencySwitcher currency={currency} setCurrency={setCurrency} />
        </div>
      </header>

      {cancelled && (
        <div className="card border border-amber-500/30 text-sm text-amber-200">
          Checkout was cancelled, so your plan has not changed. Pick a plan below to try again.
        </div>
      )}
      {err && <div className="card text-red-400">{err}</div>}

      {/* Duration selector: one choice drives both cards and checkout. */}
      <div className="flex flex-wrap items-center justify-center gap-2" role="group" aria-label="Access duration">
        {PLAN_DURATIONS.map((d) => (
          <button
            key={d.id}
            type="button"
            onClick={() => setDuration(d.id)}
            aria-pressed={duration === d.id}
            className={`rounded-full border px-4 py-2 text-sm font-bold transition ${duration === d.id ? "border-brand bg-brand text-black" : "border-brand-border text-gray-300 hover:border-brand/60"}`}
          >
            {d.label}
            {d.saving && <span className={`ml-2 text-xs font-semibold ${duration === d.id ? "text-black/70" : "text-brand"}`}>{d.saving}</span>}
          </button>
        ))}
      </div>

      {/* Plan cards: Premium is the anchor — elevated, ringed, badged —
          VIP stays clean beside it. Prices come from lib/pricing only. */}
      <div className="grid items-stretch gap-5 md:grid-cols-2">
        {tiers.map((t) => {
          const price = priceFor(t.id, duration);
          const featured = t.id === "PREMIUM";
          return (
            <div
              key={t.id}
              id={`plan-${t.id.toLowerCase()}`}
              className={`relative flex scroll-mt-24 flex-col rounded-3xl border-2 bg-brand-card p-5 sm:p-8 ${t.color} ${featured ? "shadow-2xl ring-1 ring-premium/40 md:-translate-y-2" : "shadow-lg"}`}
            >
              {featured && (
                <span className="absolute -top-3 right-6 rounded-full bg-premium px-3 py-1 text-xs font-bold text-white shadow">
                  Most complete
                </span>
              )}
              <div className={`flex items-center gap-2 text-sm font-bold uppercase tracking-[0.2em] ${t.accent}`}>
                <span aria-hidden="true" className="text-lg">{t.glyph}</span>
                {t.name}
              </div>
              <p className="mt-2 text-sm leading-6 text-gray-400">
                {featured
                  ? "Everything in VIP, plus Premium selections and the deepest match previews we publish."
                  : "The VIP category, Bet Builder and StatsPad for punters who want more than the free card."}
              </p>
              <div className="mt-4 flex items-baseline gap-2">
                <span className="text-4xl font-extrabold tracking-tight sm:text-5xl">
                  {localEstimate(price.ngn) ?? formatNgn(price.ngn)}
                </span>
                <span className="text-sm text-gray-400">/ {planDurationLabel(duration)}</span>
              </div>
              <div className="mt-1 text-sm text-gray-400">
                {localEstimate(price.ngn)
                  ? <>{formatNgn(price.ngn)} equivalent · final {currency} amount at Bachs checkout</>
                  : <>{formatUsd(price.usd)} if you pay in USDT · renew yourself when the period ends</>}
              </div>
              <ul className="mt-4 flex-1 space-y-2 text-sm text-gray-200 sm:mt-6 sm:space-y-3">
                {t.features.map((f) => (
                  <li key={f} className="flex gap-3">
                    <span aria-hidden="true" className={`font-bold ${t.accent}`}>✓</span>
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
              <button
                disabled={busy === t.id}
                onClick={() => choose(t.id)}
                className={`btn mt-5 w-full justify-center py-3 sm:mt-8 text-base font-bold disabled:opacity-50 ${featured ? "bg-premium text-white hover:opacity-90" : "btn-primary"}`}
              >
                {busy === t.id ? "Redirecting…" : `Get ${t.name} — ${planDurationLabel(duration)}`}
              </button>
              <p className="mt-3 text-center text-xs text-gray-500">
                Secure checkout · No automatic renewal · Access stops on its own
              </p>
            </div>
          );
        })}
      </div>


      {/* Trust proof: only verifiable claims — public record, free daily
          cards, named processors, no auto-renewal. No invented testimonials
          or win rates. */}
      <section className="card p-6 sm:p-8" aria-label="Why punters trust BetGenius">
        <h2 className="text-lg font-bold text-gray-100">Why punters trust BetGenius</h2>
        <div className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {[
            { title: "Results settled in public", body: "Every published pick is settled openly on our track record page — wins and losses, nothing quietly deleted.", href: "/track-record", cta: "See the track record" },
            { title: "Free cards every day", body: "Genius, Goals, Best of the Day and Banker cards post free daily on Telegram from 8am Nigerian time. Judge us before you pay.", href: "https://t.me/betgenius_ng", cta: "Join @betgenius_ng" },
            { title: "Secure, named processors", body: "Payments run on Bachs or Paystack secure checkout. BetGenius never sees your card or bank details.", href: "#pay-with", cta: "How payment works" },
            { title: "No auto-renewal trap", body: "One payment for the period you choose, then access stops on its own. Nothing is charged again and there is no plan to cancel.", href: "/methodology", cta: "Our methodology" },
          ].map((item) => (
            <div key={item.title} className="rounded-2xl border border-brand-border p-5">
              <p className="font-bold text-gray-100"><span aria-hidden="true" className="text-brand">✓ </span>{item.title}</p>
              <p className="mt-2 text-sm leading-6 text-gray-400">{item.body}</p>
              <Link href={item.href} className="mt-3 inline-block text-sm font-semibold text-brand hover:underline">{item.cta} →</Link>
            </div>
          ))}
        </div>
        <ul className="mt-6 flex flex-wrap items-center justify-center gap-x-8 gap-y-2 text-sm font-bold text-gray-300" aria-label="Payment methods">
          <li>Bachs</li><li>Paystack</li><li>OPay</li><li>Bank transfer</li><li>Mobile money</li><li>Crypto</li>
        </ul>
        <p className="mt-3 text-center text-xs text-gray-500">Instant unlock on confirmation · 18+ · Paid access provides analysis; it does not guarantee that any prediction will win.</p>
      </section>

      <section className="card space-y-2 p-6 sm:p-8" aria-label="Payment questions">
        <h2 className="text-lg font-bold text-gray-100">Payment questions, answered</h2>
        {[
          ["What happens right after I pay?", "Your plan unlocks as soon as Bachs or Paystack confirms the payment — usually within a minute, even if you close the page. Sign in and your VIP or Premium categories are open."],
          ["Will I be charged again when my period ends?", "No. There is no automatic renewal and no card kept on file by BetGenius. When your chosen period ends, access stops on its own; renew only if you choose to."],
          ["I paid but access has not opened. What do I do?", "Wait a few minutes and refresh while signed in. If it is still locked, contact support with your payment reference — every payment is recorded and can be traced and applied to your account."],
          ["Can I pay without a card?", "Yes. Bachs checkout offers bank transfer, OPay, mobile money (including Kenya and Ghana) and crypto, and direct bank transfer is available on this page."],
          ["Is BetGenius a bookmaker?", "No. BetGenius sells football analysis and predictions. We do not accept bets or hold betting balances — you place any bets with your own bookmaker."],
        ].map(([q, a]) => (
          <details key={q} className="group rounded-xl border border-brand-border">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-gray-200 [&::-webkit-details-marker]:hidden">
              <span>{q}</span>
              <span aria-hidden="true" className="text-gray-500 transition group-open:rotate-180">▾</span>
            </summary>
            <p className="border-t border-brand-border px-4 py-4 text-sm leading-6 text-gray-400">{a}</p>
          </details>
        ))}
      </section>

      {choosing && primaryMethod && (
        <section id="pay-with" className="overflow-hidden rounded-3xl border border-brand/40 bg-brand-card shadow-2xl scroll-mt-24" aria-live="polite">
          <div className="flex items-baseline justify-between gap-3 px-6 pt-6 sm:px-8">
            <h2 className="text-lg font-bold text-gray-100">Complete your payment</h2>
            <button type="button" onClick={() => setChoosing(null)} className="text-sm text-gray-400 hover:text-gray-200">Cancel</button>
          </div>

          {/* Order summary strip */}
          <div className="mx-6 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-brand-border px-5 py-4 sm:mx-8">
            <p className="text-sm text-gray-300">
              <span className="font-bold text-gray-100">{choosing === "PREMIUM" ? "Premium" : "VIP"}</span>
              {" "}· {planDurationLabel(duration)} · No automatic renewal
            </p>
            <p className="text-right">
              <span className="block text-2xl font-extrabold">{formatNgn(priceFor(choosing, duration).ngn)}</span>
              {localEstimate(priceFor(choosing, duration).ngn) && (
                <span className="block text-xs text-gray-400">{localEstimate(priceFor(choosing, duration).ngn)} · final amount at checkout</span>
              )}
            </p>
          </div>

          {/* Primary processor panel */}
          <div className="px-6 py-6 sm:px-8">
            <div className="rounded-2xl border-2 border-brand/60 p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-[0.2em] text-brand">
                    {primaryMethod === "BACHS" ? "Recommended" : "Pay online"}
                  </p>
                  <h3 className="mt-1 text-2xl font-extrabold">{methodCopy(primaryMethod, choosing, duration, usdtNetwork).title}</h3>
                </div>
                <span className="text-sm font-semibold text-brand">Fastest unlock →</span>
              </div>
              <p className="mt-3 max-w-xl text-sm leading-6 text-gray-300">
                {primaryMethod === "BACHS"
                  ? "Pay by card, bank transfer, OPay, mobile money or crypto on Bachs' secure checkout — including mobile money in Kenya, Ghana and other supported countries, shown in your local currency where available. Your plan unlocks as soon as payment is confirmed, even if you close the page."
                  : methodCopy(primaryMethod, choosing, duration, usdtNetwork).detail}
              </p>
              {primaryMethod === "BACHS" && (
                <ul className="mt-4 flex flex-wrap gap-2 text-xs font-semibold text-gray-200">
                  {["Card", "Bank transfer", "OPay", "Mobile money", "Crypto"].map((label) => (
                    <li key={label} className="rounded-full border border-brand-border px-3 py-1">{label}</li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                disabled={busy === choosing}
                onClick={() => pay(choosing, primaryMethod)}
                className="btn btn-primary mt-6 w-full justify-center py-3.5 text-base font-bold disabled:opacity-50"
              >
                {busy === choosing ? "Opening secure checkout…" : `Pay ${primaryMethod === "BACHS" ? (localEstimate(priceFor(choosing, duration).ngn) ?? formatNgn(priceFor(choosing, duration).ngn)) : formatNgn(priceFor(choosing, duration).ngn)} with ${methodCopy(primaryMethod, choosing, duration, usdtNetwork).title}`}
              </button>
              <p className="mt-3 text-center text-xs text-gray-500">
                BetGenius never sees your card or bank details.
              </p>
            </div>

            {/* Alternatives: small closed disclosures, opened on click only. */}
            {alternativeMethods.length > 0 && (
              <div className="mt-6">
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-gray-500">Other ways to pay</p>
                <div className="mt-3 space-y-2">
                  {alternativeMethods.map((m) => {
                    const copy = methodCopy(m, choosing, duration, usdtNetwork);
                    return (
                      <details key={m} className="group rounded-xl border border-brand-border">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-gray-200 [&::-webkit-details-marker]:hidden">
                          <span>{copy.title}</span>
                          <span aria-hidden="true" className="text-gray-500 transition group-open:rotate-180">▾</span>
                        </summary>
                        <div className="border-t border-brand-border px-4 py-4">
                          <p className="text-sm leading-6 text-gray-400">{copy.detail}</p>
                          <button
                            type="button"
                            disabled={busy === choosing}
                            onClick={() => pay(choosing, m)}
                            className="btn btn-ghost mt-4 w-full justify-center py-2.5 text-sm font-bold disabled:opacity-50"
                          >
                            {busy === choosing ? "Opening…" : `Continue with ${copy.title}`}
                          </button>
                        </div>
                      </details>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      <section className="card space-y-2 p-6 text-sm leading-6 text-gray-300 sm:p-8">
        <h2 className="text-lg font-bold text-gray-100">How payment works</h2>
        {methods.some((m) => m !== "BANK" && m !== "USDT") && (
          <p>Online payments happen on {[methods.includes("BACHS") && "Bachs", methods.includes("PAYSTACK") && "Paystack", methods.includes("KORAPAY") && "Korapay", methods.includes("FLUTTERWAVE") && "Flutterwave"].filter(Boolean).join(" or ")}&apos;s secure checkout page, which shows the payment methods available to you; BetGenius never sees your card or bank details. Your plan unlocks as soon as the payment is confirmed, even if you have closed the page.</p>
        )}
        {(methods.includes("BANK") || methods.includes("USDT")) && (
          <p>You can also pay {methods.includes("BANK") ? "by direct transfer to the business account shown at checkout, without entering any card details" : ""}{methods.includes("BANK") && methods.includes("USDT") ? " or " : ""}{methods.includes("USDT") ? "in USDT" : ""}. These payments require manual confirmation before access is activated. Please verify the recipient account name in your banking app.</p>
        )}
        <p>If you cancel or leave checkout, nothing changes and you can start again from this page at any time.</p>
      </section>

      <section className="card space-y-3 p-6 sm:p-8">
        <h2 className="text-lg font-bold">Before choosing a plan</h2>
        <p className="text-sm leading-6 text-gray-300">VIP adds the VIP prediction category plus Bet Builder and StatsPad. Premium includes the VIP features, Premium-category selections, deeper match previews and priority support. Paid access provides analysis; it does not guarantee that any prediction will win.</p>
        <p className="text-sm leading-6 text-gray-300">Review the public <Link href="/track-record" className="text-brand hover:underline">prediction track record</Link> and <Link href="/methodology" className="text-brand hover:underline">methodology</Link> before paying. Access runs for the period you chose from payment and then stops on its own — nothing is charged automatically and there is no plan to cancel. Access remains subject to the current subscription terms.</p>
        <p className="text-xs leading-5 text-gray-500">Only bet with money you can afford to lose. See our <Link href="/responsible-gambling" className="text-brand hover:underline">responsible gambling guidance</Link>.</p>
      </section>
    </div>
  );
}
