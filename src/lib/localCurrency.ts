/**
 * Display-only local-currency estimates for the pricing page.
 *
 * The charge is always the naira price in lib/pricing (Bachs adaptive
 * pricing converts at checkout for mobile-money corridors). This module
 * only helps a visitor size the price up in a currency they think in:
 * country is inferred from browser locale + timezone (no permission, no
 * IP lookup), and the visitor can switch currency manually. Estimates
 * are labelled approximate in the UI; Bachs shows the final amount.
 */
export type DisplayCurrency = "NGN" | "KES" | "GHS" | "UGX" | "TZS" | "RWF" | "ZMW" | "MWK" | "XAF" | "XOF" | "USD";

export const DISPLAY_CURRENCIES: { code: DisplayCurrency; label: string }[] = [
  { code: "NGN", label: "Nigeria · ₦ NGN" },
  { code: "KES", label: "Kenya · KSh KES" },
  { code: "GHS", label: "Ghana · GH₵ GHS" },
  { code: "UGX", label: "Uganda · USh UGX" },
  { code: "TZS", label: "Tanzania · TSh TZS" },
  { code: "RWF", label: "Rwanda · RF RWF" },
  { code: "ZMW", label: "Zambia · ZK ZMW" },
  { code: "MWK", label: "Malawi · MK MWK" },
  { code: "XAF", label: "Central Africa · FCFA XAF" },
  { code: "XOF", label: "West Africa · CFA XOF" },
  { code: "USD", label: "US Dollar · $ USD" },
];

const COUNTRY_CURRENCY: Record<string, DisplayCurrency> = {
  NG: "NGN", KE: "KES", GH: "GHS", UG: "UGX", TZ: "TZS", RW: "RWF",
  ZM: "ZMW", MW: "MWK",
  CM: "XAF", CF: "XAF", TD: "XAF", CG: "XAF", GQ: "XAF", GA: "XAF",
  BJ: "XOF", BF: "XOF", CI: "XOF", GW: "XOF", ML: "XOF", NE: "XOF", SN: "XOF", TG: "XOF",
  US: "USD",
};

const TIMEZONE_CURRENCY: Record<string, DisplayCurrency> = {
  "Africa/Lagos": "NGN", "Africa/Nairobi": "KES", "Africa/Accra": "GHS",
  "Africa/Kampala": "UGX", "Africa/Dar_es_Salaam": "TZS", "Africa/Kigali": "RWF",
  "Africa/Lusaka": "ZMW", "Africa/Blantyre": "MWK",
  "Africa/Douala": "XAF", "Africa/Libreville": "XAF", "Africa/Brazzaville": "XAF",
  "Africa/Abidjan": "XOF", "Africa/Dakar": "XOF", "Africa/Bamako": "XOF",
};

/**
 * Best-effort currency: timezone first, locale region second, NGN default.
 * Timezone must win — "en-US" is the factory locale on most phones in
 * Nigeria, Ghana and Kenya, so trusting locale first showed dollars to
 * people sitting in Lagos.
 */
export function detectDisplayCurrency(): DisplayCurrency {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && TIMEZONE_CURRENCY[tz]) return TIMEZONE_CURRENCY[tz];
  } catch { /* fall through to locale */ }
  try {
    for (const locale of navigator.languages ?? [navigator.language]) {
      const region = new Intl.Locale(locale).region;
      if (region && COUNTRY_CURRENCY[region]) return COUNTRY_CURRENCY[region];
    }
  } catch { /* default below */ }
  return "NGN";
}

export function formatDisplay(ngn: number, currency: DisplayCurrency, rateFromNgn: number): string {
  const value = ngn * rateFromNgn;
  return new Intl.NumberFormat("en", {
    style: "currency", currency,
    maximumFractionDigits: value >= 100 ? 0 : 2,
  }).format(value);
}
