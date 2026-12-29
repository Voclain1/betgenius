import { priceFor, type PaidTier, type PlanDuration } from "./pricing";
/** USDT is not an ISO reporting currency. Keep funnel counts without inventing NGN or an exchange rate. */
export function checkoutAnalytics(tier: PaidTier, method: string, duration: PlanDuration = "30d") {
  const item = { item_id: `${tier}_${duration}`, item_name: `BetGenius ${tier} ${duration}`, quantity: 1 };
  return method === "USDT"
    ? { payment_type: "usdt", items: [item] }
    : {
        currency: "NGN",
        value: priceFor(tier, duration).ngn,
        payment_type: method.toLowerCase(),
        items: [{ ...item, price: priceFor(tier, duration).ngn }],
      };
}
export function paymentProviderName(
  provider: string | null | undefined,
): string {
  return provider === "flutterwave"
    ? "Flutterwave"
    : provider === "korapay"
      ? "Korapay"
      : provider === "bachs"
        ? "Bachs"
      : provider === "paystack"
        ? "Paystack"
        : "Your payment provider";
}
