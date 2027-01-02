import Link from "next/link";
import { PLAN_PRICING, formatNgn } from "@/lib/pricing";
import { TELEGRAM_CHANNEL_HANDLE, TELEGRAM_CHANNEL_URL } from "@/lib/telegram";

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
const PROMO_COPIES = [
  {
    kicker: "Premium & VIP access available",
    headline: "BET SMARTER. PLAY WITH BETTER INSIGHT.",
    body: "Stop guessing your next football bet. Get carefully selected VIP and Premium predictions every day — stronger betting opportunities and daily insight designed to help you make more informed decisions. Don't settle for ordinary predictions when you can access more.",
    ctas: [{ label: "Unlock Premium Access", tier: "PREMIUM" }, { label: "Get VIP Access", tier: "VIP" }],
    foot: "No guarantees. Just a more informed approach to football betting. 18+.",
  },
  {
    kicker: "Premium. VIP. Your next level.",
    headline: "NOT EVERY PICK MAKES THE CUT.",
    body: "Quality over quantity — that's the BetGenius approach. Our Premium and VIP selections focus on carefully evaluated football opportunities, so you spend less time searching and more time on the games that matter. Exclusive packages, up a level.",
    ctas: [{ label: "Choose Your Plan", tier: "PREMIUM" }],
    foot: "Make every decision count. No pick is guaranteed. 18+.",
  },
  {
    kicker: "Ready to level up?",
    headline: "YOUR FOOTBALL BETTING DESERVES AN UPGRADE.",
    body: "While others make random selections, access structured daily predictions backed by careful match analysis. Premium and VIP give you exclusive selections built for bettors who take their decisions seriously — quality daily picks, or a more exclusive experience.",
    ctas: [{ label: "Join Premium", tier: "PREMIUM" }, { label: "Unlock VIP", tier: "VIP" }],
    foot: "Bet smarter. Stay disciplined. Play responsibly. 18+.",
  },
] as const;

/** Rotate Voclain's three copies daily (Lagos), offset per placement so mid/end differ. */
function promoCopy(placement?: string) {
  const day = Math.floor((Date.now() + 60 * 60 * 1000) / 86400000);
  const offset = placement ? [...placement].reduce((a, c) => a + c.charCodeAt(0), 0) : 0;
  return PROMO_COPIES[(day + offset) % PROMO_COPIES.length];
}

export function PromoBanner({ placement, variant = "inline" }: { placement?: string; variant?: "inline" | "hero" | "compact" }) {
  const copy = promoCopy(placement);
  if (variant === "compact") {
    // Homepage advert (Voclain, 2 Jan 2027): one slim band, materially
    // shorter than the hero/inline banner — headline, one line, CTAs and
    // the small price line only.
    return (
      <section aria-label="VIP and Premium plans" data-promo-copy={copy.headline} className="brand-surface overflow-hidden rounded-2xl px-4 py-4 shadow-xl sm:px-6">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-[11px] font-bold uppercase tracking-widest text-brand">★ VIP · ◆ Premium — {copy.kicker}</p>
            <h2 className="mt-1 text-lg font-extrabold leading-tight text-gray-100 sm:text-xl">{copy.headline}</h2>
            <p className="mt-1 text-xs leading-5 text-gray-400">
              Daily ranked picks · Odds shown · Clear reasoning · Private Telegram channel · Results settled in public
            </p>
            <p className="mt-1 text-xs text-gray-400">VIP <span data-local-price={PLAN_PRICING.VIP.ngn}>{formatNgn(PLAN_PRICING.VIP.ngn)}</span>/month{" · "}Premium <span data-local-price={PLAN_PRICING.PREMIUM.ngn}>{formatNgn(PLAN_PRICING.PREMIUM.ngn)}</span>/month · 2-week, 6-month and yearly plans available · no auto-renewal · {copy.foot}</p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            {copy.ctas.map((cta) => (
              <Link key={cta.label} href="/pricing" className={`btn justify-center px-4 py-2 text-sm font-bold hover:opacity-90 ${cta.tier === "VIP" ? "bg-vip text-black" : "bg-premium text-white"}`}>{cta.label}</Link>
            ))}
          </div>
        </div>
      </section>
    );
  }
  return (
    <section aria-label="VIP and Premium plans" data-promo-copy={copy.headline} className={`brand-surface overflow-hidden rounded-3xl px-5 shadow-xl sm:px-8 ${variant === "hero" ? "py-8 text-center" : variant === "compact" ? "py-5" : "py-6"}`}>
      <p className="text-xs font-bold uppercase tracking-widest text-brand">★ VIP · ◆ Premium — {copy.kicker}</p>
      <h2 className={`mt-2 font-extrabold leading-tight text-gray-100 ${variant === "hero" ? "mx-auto max-w-2xl text-2xl sm:text-3xl" : "text-xl sm:text-2xl"}`}>{copy.headline}</h2>
      <p className={`mt-2 text-sm leading-6 text-gray-300 ${variant === "hero" ? "mx-auto max-w-xl" : "max-w-2xl"}`}>{copy.body}</p>
      <p className="mt-3 text-xs font-semibold leading-5 text-brand">Daily ranked picks · Odds shown · Clear reasoning · Private Telegram channel · Results settled in public</p>
      <div className={`mt-4 flex flex-wrap gap-3 ${variant === "hero" ? "justify-center" : ""}`}>
        {copy.ctas.map((cta) => (
          <Link key={cta.label} href="/pricing" className={`btn justify-center px-5 py-2.5 font-bold hover:opacity-90 ${cta.tier === "VIP" ? "bg-vip text-black" : "bg-premium text-white"}`}>{cta.label}</Link>
        ))}
      </div>
      <p className="mt-3 text-xs text-gray-400">VIP <span data-local-price={PLAN_PRICING.VIP.ngn}>{formatNgn(PLAN_PRICING.VIP.ngn)}</span>/month{" · "}Premium <span data-local-price={PLAN_PRICING.PREMIUM.ngn}>{formatNgn(PLAN_PRICING.PREMIUM.ngn)}</span>/month</p>
      <p className="mt-1 text-xs text-gray-400">2-week, 6-month and yearly plans available · no auto-renewal</p>
      <p className="mt-2 text-xs text-gray-500">{copy.foot}</p>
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

const PROMO_SCRIPT = `
(function(){
  try{
    var TZ={ "Africa/Lagos":"NGN","Africa/Nairobi":"KES","Africa/Accra":"GHS","Africa/Kampala":"UGX","Africa/Dar_es_Salaam":"TZS","Africa/Kigali":"RWF","Africa/Lusaka":"ZMW","Africa/Blantyre":"MWK","Africa/Douala":"XAF","Africa/Libreville":"XAF","Africa/Brazzaville":"XAF","Africa/Abidjan":"XOF","Africa/Dakar":"XOF","Africa/Bamako":"XOF" };
    var cur=null;
    try{ cur=localStorage.getItem("display-currency"); }catch(e){}
    if(!cur){ try{ cur=TZ[Intl.DateTimeFormat().resolvedOptions().timeZone]||"NGN"; }catch(e){ cur="NGN"; } }
    var fmt=function(ngn,rate){ return "\\u2248 "+new Intl.NumberFormat("en",{style:"currency",currency:cur,maximumFractionDigits:ngn*rate>=100?0:2}).format(ngn*rate); };
    var priceText={ VIP:"\\u20A614,900", PREMIUM:"\\u20A624,900" };
    var applyPrices=function(){
      document.querySelectorAll("[data-local-price]").forEach(function(el){
        var ngn=Number(el.getAttribute("data-local-price"));
        if(ngn===14900) el.textContent=priceText.VIP;
        if(ngn===24900) el.textContent=priceText.PREMIUM;
      });
      var sp=document.getElementById("promo-sticky-price");
      if(sp) sp.textContent=(sp.getAttribute("data-tier")==="VIP"?priceText.PREMIUM:priceText.VIP)+"/month \\u00B7 other plans available";
    };
    if(cur!=="NGN"){
      fetch("/api/fx").then(function(r){return r.ok?r.json():null;}).then(function(j){
        var rate=j&&j.rates&&j.rates[cur]; if(!rate) return;
        priceText.VIP=fmt(14900,rate); priceText.PREMIUM=fmt(24900,rate); applyPrices();
      }).catch(function(){});
    }
    // Phone sticky bar: tier-aware, dismissible 7 days, off auth/pricing/pay.
    if(window.innerWidth>=640) return;
    var path=location.pathname;
    if(/^\\/(pricing|login|register|pay|forgot-password|reset-password)(\\/|$)/.test(path)) return;
    try{ if(Date.now()<Number(localStorage.getItem("promo-sticky-dismissed")||0)) return; }catch(e){}
    // Appear only after the visitor has scrolled into the content and
    // settled — never fight first-screen elements (or ad close buttons).
    var shown=false;
    var maybeShow=function(){
      if(shown) return;
      var scrolled=window.scrollY>Math.max(600,window.innerHeight*0.8);
      if(!scrolled) return;
      shown=true;
      window.removeEventListener("scroll",maybeShow);
      showBar();
    };
    window.addEventListener("scroll",maybeShow,{passive:true});
    setTimeout(maybeShow,15000);
    function showBar(){
    fetch("/api/auth/session").then(function(r){return r.ok?r.json():null;}).then(function(s){
      var tier=s&&s.user&&s.user.tier;
      if(tier==="PREMIUM") return;
      var vip=tier==="VIP";
      var bar=document.createElement("div");
      bar.className="fixed inset-x-3 bottom-3 z-40 flex items-center gap-3 rounded-2xl border border-brand-border bg-brand-card/95 px-4 py-3 shadow-2xl backdrop-blur sm:hidden";
      bar.innerHTML='<div class="min-w-0 flex-1"><p class="truncate text-sm font-bold text-gray-100">'+(vip?"\\u25C6 Go Premium":"\\u2605 Unlock VIP picks")+'</p><p id="promo-sticky-price" data-tier="'+(vip?"VIP":"FREE")+'" class="text-xs text-gray-400"></p></div>'
        +'<a href="/pricing" class="btn shrink-0 px-4 py-2 text-sm font-bold '+(vip?"bg-premium text-white":"bg-vip text-black")+'">'+(vip?"Upgrade":"Get VIP")+'</a>'
        +'<button type="button" aria-label="Dismiss" class="shrink-0 rounded-md p-1 text-gray-500">\\u2715</button>';
      bar.querySelector("button").addEventListener("click",function(){
        bar.remove();
        try{ localStorage.setItem("promo-sticky-dismissed",String(Date.now()+7*24*3600*1000)); }catch(e){}
      });
      document.body.appendChild(bar);
      applyPrices();
    }).catch(function(){});
    }
  }catch(e){}
})();
`;

/**
 * Sticky bar + local-price fill as one inline script: zero bundle weight,
 * which is what keeps every page inside its performance budget. Same
 * pattern as the theme/preloader init scripts in the root layout.
 */
export function PromoScript() {
  return <script dangerouslySetInnerHTML={{ __html: PROMO_SCRIPT }} />;
}

/** Join-the-channel banner. Server-rendered, zero client JS. */
export function TelegramBanner() {
  return (
    <section aria-label="Join BetGenius on Telegram" className="overflow-hidden rounded-3xl border border-[#229ED9]/40 bg-brand-card px-5 py-6 shadow-xl sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-widest text-[#229ED9]">✈ Telegram channel</p>
          <h2 className="mt-1 text-xl font-extrabold leading-tight text-gray-100 sm:text-2xl">
            Today&apos;s picks, straight to your phone
          </h2>
          <p className="mt-1 max-w-xl text-sm leading-6 text-gray-300">
            Join {TELEGRAM_CHANNEL_HANDLE} for daily tips, Bet of the Day and settled results. Free to join, leave any time.
          </p>
        </div>
        <a
          href={TELEGRAM_CHANNEL_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn shrink-0 justify-center bg-[#229ED9] px-5 py-3 font-bold text-white hover:opacity-90"
        >
          ✈ Join on Telegram
        </a>
      </div>
    </section>
  );
}
