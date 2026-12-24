"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PLAN_PRICING, formatNgn, type PaidTier } from "@/lib/pricing";

/**
 * Bachs Elements embedded checkout (Payment Element: card, bank transfer,
 * OPay, mobile money, crypto in one widget) mounted on /pricing.
 *
 * Safety contract, same as hosted:
 * - The server created the session with the PLAN_PRICING amount; this
 *   component only receives a client_secret for that one session.
 * - Card/PIN/OTP inputs live in Bachs iframes; our JS never sees them.
 * - confirmPayment's result NEVER grants access. On succeeded/processing
 *   we send the payer to /dashboard?paid=1, where the server verify route
 *   re-fetches the session from Bachs; the signed webhook grants exactly
 *   once even if the tab closes here.
 * - Any load/init failure offers the hosted checkout fallback instead of
 *   dead-ending the payer.
 *
 * Loaded via next/dynamic from the pricing page only when the Bachs panel
 * opens, so the Elements script and this code stay out of first load.
 */

type BachsGlobal = {
  elements: (opts: { clientSecret: string; appearance?: unknown }) => any;
  confirmPayment: (opts: { elements: any }) => Promise<any>;
};

declare global {
  interface Window {
    Bachs?: () => BachsGlobal;
  }
}

const APPEARANCE = {
  theme: "night",
  variables: {
    colorPrimary: "#00c853",
    colorBackground: "#111820",
    colorText: "#f3f4f6",
    colorTextSecondary: "#9ca3af",
    borderRadius: "12px",
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  },
};

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${src}"]`);
    if (existing) {
      if (window.Bachs) return resolve();
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("script")), { once: true });
      return;
    }
    const script = document.createElement("script");
    // Plain script tag, never type=module: the SDK reads
    // document.currentScript.src to locate its secure iframe origin.
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("script"));
    document.head.appendChild(script);
  });
}

export default function BachsElementsCheckout({
  tier,
  onFallback,
}: {
  tier: PaidTier;
  onFallback: () => void;
}) {
  const router = useRouter();
  const mountRef = useRef<HTMLDivElement>(null);
  const bachsRef = useRef<BachsGlobal | null>(null);
  const elementsRef = useRef<any>(null);
  const referenceRef = useRef<string>("");
  const [phase, setPhase] = useState<"loading" | "ready" | "confirming" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let paymentElement: any = null;
    (async () => {
      try {
        const res = await fetch("/api/payments/bachs/initialize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tier, uiMode: "embedded" }),
        });
        const j = await res.json().catch(() => null);
        if (!res.ok || !j?.clientSecret || !j?.scriptUrl) {
          throw new Error(j?.error || "Could not start checkout");
        }
        referenceRef.current = j.reference ?? "";
        await loadScript(j.scriptUrl);
        if (cancelled) return;
        if (!window.Bachs) throw new Error("Checkout failed to load");
        const bachs = window.Bachs();
        const elements = bachs.elements({ clientSecret: j.clientSecret, appearance: APPEARANCE });
        paymentElement = elements.create("payment");
        if (!mountRef.current) return;
        await paymentElement.mount(mountRef.current);
        if (cancelled) return;
        bachsRef.current = bachs;
        elementsRef.current = elements;
        setPhase("ready");
      } catch (e: any) {
        if (cancelled) return;
        setError(e?.message || "Embedded checkout could not load.");
        setPhase("failed");
      }
    })();
    return () => {
      cancelled = true;
      try {
        paymentElement?.destroy?.();
      } catch {
        // Already torn down.
      }
    };
    // One session per panel open/tier; remounting creates a fresh intent.
  }, [tier]);

  const confirm = async () => {
    if (!bachsRef.current || !elementsRef.current || phase === "confirming") return;
    setPhase("confirming");
    setError(null);
    try {
      const result = await bachsRef.current.confirmPayment({ elements: elementsRef.current });
      if (result?.error) {
        setError(result.error.message || "Payment could not be completed. Check the details and try again.");
        setPhase("ready");
        return;
      }
      const status = result?.paymentIntent?.status ?? result?.status;
      if (status === "requires_action" || status === "requires_payment_method") {
        // Verification (PIN/OTP/3DS) renders inside the widget; the payer
        // completes it and presses Pay again.
        setPhase("ready");
        return;
      }
      // succeeded or processing: access is granted by the server webhook /
      // verify re-fetch, never by this result. The dashboard shows the
      // confirmation state and asks the server to verify now.
      router.push(`/dashboard?paid=1&provider=bachs&reference=${encodeURIComponent(referenceRef.current)}`);
    } catch (e: any) {
      setError(e?.message || "Payment could not be completed. Try again.");
      setPhase("ready");
    }
  };

  if (phase === "failed") {
    return (
      <div className="mt-6 rounded-2xl border border-brand-border p-5 text-center">
        <p className="text-sm text-gray-300">{error}</p>
        <button type="button" onClick={onFallback} className="btn btn-primary mt-4 w-full justify-center py-3 text-base font-bold">
          Continue on Bachs secure checkout instead
        </button>
      </div>
    );
  }

  return (
    <div className="mt-6">
      <div ref={mountRef} className="min-h-[220px] rounded-2xl border border-brand-border bg-[#111820] p-4" aria-label="Secure payment form" />
      {phase === "loading" && <p className="mt-3 text-center text-sm text-gray-400">Loading secure payment form…</p>}
      {error && <p className="mt-3 text-sm text-red-400" role="alert">{error}</p>}
      <button
        type="button"
        disabled={phase !== "ready"}
        onClick={confirm}
        className="btn btn-primary mt-5 w-full justify-center py-3.5 text-base font-bold disabled:opacity-50"
      >
        {phase === "confirming" ? "Confirming payment…" : `Pay ${formatNgn(PLAN_PRICING[tier].ngn)} securely`}
      </button>
      <p className="mt-3 text-center text-xs text-gray-500">
        Card and bank details go straight to Bachs — BetGenius never sees them. Your plan unlocks as soon as payment is confirmed.
      </p>
      <button type="button" onClick={onFallback} className="mt-2 w-full text-center text-xs font-semibold text-gray-400 hover:text-gray-200">
        Prefer the Bachs hosted page? Continue there instead
      </button>
    </div>
  );
}
