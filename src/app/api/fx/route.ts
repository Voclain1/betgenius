import { NextResponse } from "next/server";

/**
 * NGN exchange rates for display-only price estimates. Cached upstream
 * for 12 hours; on any failure returns empty rates and the pricing page
 * simply stays in naira. Never used for charging.
 */
export const revalidate = 43200;

const WANTED = ["KES", "GHS", "UGX", "TZS", "RWF", "ZMW", "MWK", "XAF", "XOF", "USD"];

export async function GET() {
  try {
    const res = await fetch("https://open.er-api.com/v6/latest/NGN", {
      next: { revalidate: 43200 },
    });
    if (!res.ok) throw new Error(String(res.status));
    const j = (await res.json()) as { rates?: Record<string, number> };
    const rates: Record<string, number> = {};
    for (const code of WANTED) {
      const rate = j.rates?.[code];
      if (typeof rate === "number" && rate > 0) rates[code] = rate;
    }
    return NextResponse.json({ base: "NGN", rates });
  } catch {
    return NextResponse.json({ base: "NGN", rates: {} });
  }
}
