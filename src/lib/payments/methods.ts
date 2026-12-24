import { randomInt } from "node:crypto";

/**
 * Which ways to pay are switched on, and the details customers need.
 *
 * Each method is on only when its settings exist in the environment, so a
 * method can be added or withdrawn from Vercel without a code change, and a
 * half-configured one never appears:
 *
 *   BACHS        BACHS_CHECKOUT_ENABLED=on AND the scoped key + webhook
 *                secret for BACHS_ENVIRONMENT (sandbox unless explicitly
 *                "live"). Secret presence alone never enables Bachs.
 *   PAYSTACK     PAYSTACK_SECRET_KEY, unless PAYSTACK_NEW_CHECKOUT_DISABLED=on
 *                (new checkouts only; verification/webhooks keep working)
 *   FLUTTERWAVE  FLUTTERWAVE_SECRET_KEY and FLUTTERWAVE_SECRET_HASH (the
 *                webhook secret — without it payments could not be confirmed
 *                when the payer closes the tab)
 *   KORAPAY      KORAPAY_SECRET_KEY (also signs its webhooks)
 *   BANK         BANK_TRANSFER_BANK_NAME, BANK_TRANSFER_ACCOUNT_NUMBER,
 *                BANK_TRANSFER_ACCOUNT_NAME
 *   USDT         USDT_WALLET_ADDRESS (USDT_NETWORK, default "TRC20")
 */
export type PaymentMethod = "BACHS" | "PAYSTACK" | "KORAPAY" | "FLUTTERWAVE" | "BANK" | "USDT";

export type BachsEnvironment = "sandbox" | "live";

/**
 * Bachs configuration, resolved from the environment. Fails closed:
 * the enable flag must be exactly "on", the environment defaults to
 * sandbox (live only when explicitly selected), and the key prefix must
 * match the environment, so a live key can never be sent to the sandbox
 * host or a sandbox key to production.
 */
export function bachsConfig(env: Record<string, string | undefined> = process.env): {
  environment: BachsEnvironment;
  apiKey: string;
  webhookSecret: string;
  checkoutEnabled: boolean;
} | null {
  const environment: BachsEnvironment = env.BACHS_ENVIRONMENT === "live" ? "live" : "sandbox";
  const apiKey = (environment === "live" ? env.BACHS_LIVE_SECRET_KEY : env.BACHS_SANDBOX_SECRET_KEY) ?? "";
  const webhookSecret = (environment === "live" ? env.BACHS_LIVE_WEBHOOK_SECRET : env.BACHS_SANDBOX_WEBHOOK_SECRET) ?? "";
  const prefix = environment === "live" ? "sk_live_" : "sk_sandbox_";
  if (!apiKey.startsWith(prefix) || !webhookSecret) return null;
  return { environment, apiKey, webhookSecret, checkoutEnabled: env.BACHS_CHECKOUT_ENABLED === "on" };
}

/**
 * Bachs Elements (embedded checkout on our pricing page) is a separate,
 * default-off switch on top of hosted Bachs: BACHS_ELEMENTS=on AND hosted
 * Bachs enabled. Off = the hosted redirect exactly as before; flipping it
 * off is the instant rollback. Never promoted by secret presence.
 */
export function bachsElementsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.BACHS_ELEMENTS === "on" && Boolean(bachsConfig(env)?.checkoutEnabled);
}

export function paystackNewCheckoutDisabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.PAYSTACK_NEW_CHECKOUT_DISABLED === "on";
}

export function enabledMethods(env: Record<string, string | undefined> = process.env): PaymentMethod[] {
  const methods: PaymentMethod[] = [];
  if (bachsConfig(env)?.checkoutEnabled) methods.push("BACHS");
  if (env.PAYSTACK_SECRET_KEY && !paystackNewCheckoutDisabled(env)) methods.push("PAYSTACK");
  // Direct business-bank transfer is the second checkout choice when configured;
  // hide it until the actual registered account details are supplied and verified.
  if (env.BANK_TRANSFER_BUSINESS_VERIFIED === "on" && env.BANK_TRANSFER_BANK_NAME && env.BANK_TRANSFER_ACCOUNT_NUMBER && env.BANK_TRANSFER_ACCOUNT_NAME) methods.push("BANK");
  if (env.KORAPAY_SECRET_KEY) methods.push("KORAPAY");
  if (env.FLUTTERWAVE_SECRET_KEY && env.FLUTTERWAVE_SECRET_HASH) methods.push("FLUTTERWAVE");
  if (env.USDT_WALLET_ADDRESS) methods.push("USDT");
  return methods;
}

export function bankDetails(env: Record<string, string | undefined> = process.env) {
  return {
    bankName: env.BANK_TRANSFER_BANK_NAME ?? "",
    accountNumber: env.BANK_TRANSFER_ACCOUNT_NUMBER ?? "",
    accountName: env.BANK_TRANSFER_ACCOUNT_NAME ?? "",
  };
}

export function usdtDetails(env: Record<string, string | undefined> = process.env) {
  return { address: env.USDT_WALLET_ADDRESS ?? "", network: env.USDT_NETWORK || "TRC20" };
}

/** The short code a customer puts in the transfer narration. No 0/O, 1/I/L. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function newManualCode(pick: (n: number) => number = randomInt): string {
  let out = "BG-";
  for (let i = 0; i < 6; i++) out += ALPHABET[pick(ALPHABET.length)];
  return out;
}

/** The ledger reference for an approved manual payment. */
export function manualReference(code: string): string {
  return `manual_${code}`;
}
