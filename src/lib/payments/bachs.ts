import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { PLAN_PRICING, CHECKOUT_PRICE_VERSION, koboFor, type PaidTier } from "@/lib/pricing";
import { classifyPaymentAttempt } from "@/lib/paystack/failureCategory";
import { PAID_PERIOD_MS } from "@/lib/paystack/entitlement";
import { grantPayment } from "@/lib/payments/grant";
import { bachsConfig, bachsElementsEnabled, type BachsEnvironment } from "@/lib/payments/methods";
import { verifyBachsWebhook } from "@/lib/payments/bachs-signature";

/**
 * Bachs hosted checkout (one-time, 30 days, no automatic renewal).
 *
 * Contract (official docs, verified 2026-12-16):
 *   - POST /v1/checkout-sessions with exactly one pricing source; we use raw
 *     `pricing` { amount: decimal string, currency: "NGN" } so the server —
 *     never the browser, never a dashboard catalog price — sets the price.
 *     `reference` is unique per account for good; `Idempotency-Key` replays
 *     the cached response for 24h. Success redirect appends ?checkout_id=.
 *   - GET /v1/checkout-sessions/{id}: status open|completed|expired|cancelled,
 *     amount (decimal string) + currency are the BASE total/currency even
 *     when adaptive pricing collects another currency; payment_status
 *     succeeded|failed|processing|…; charge/payment_method when attempted.
 *   - Webhooks: checkout.completed (check payment_status — free checkouts
 *     fire it too) and collection.succeeded, either first, at-least-once,
 *     signed HMAC-SHA256 over "{timestamp}.{raw_body}" (V2 header preferred,
 *     rotation repeats v1=). 5xx/408/429 retry, other 4xx stop.
 *   - Sandbox https://sandbox-api.bachs.io, live https://api.bachs.io;
 *     keys sk_sandbox_… / sk_live_… are environment-scoped.
 *   Docs: https://docs.bachs.io/guides/checkout/checkout-sessions
 *         https://docs.bachs.io/api-reference/payments/create-checkout-session
 *         https://docs.bachs.io/api-reference/checkout-sessions/object
 *         https://docs.bachs.io/guides/webhooks/overview
 *
 * Principles, as with every other provider here:
 *   - THE AMOUNT IS NEVER THE BROWSER'S. Tier only; price from lib/pricing.
 *   - THE LOCAL INTENT IS RESERVED FIRST. A pending PaymentAttempt binds
 *     reference → user/tier/amount/currency/environment before any external
 *     request, so a webhook can always be matched to an immutable intent.
 *   - ARRIVING BACK GRANTS NOTHING, and neither does a signed webhook body:
 *     access is granted only after re-fetching the checkout session from
 *     Bachs server-side and passing every check against the intent.
 *   - EXACTLY ONCE via lib/payments/grant; callback, webhook and reconcile
 *     races converge on the ledger claim. A refunded/reversed row is never
 *     resurrected by a stale success event.
 *
 * Our reference carries the tier and price version: bc_<TIER>_p2_<32 hex>.
 */
const HOSTS: Record<BachsEnvironment, string> = {
  sandbox: "https://sandbox-api.bachs.io",
  live: "https://api.bachs.io",
};
const REFERENCE = /^bc_(VIP|PREMIUM)_(?:p2_)?[0-9a-f]{32}$/;
const TIMEOUT_MS = 10_000;

export function newBachsReference(tier: PaidTier): string {
  return `bc_${tier}_${CHECKOUT_PRICE_VERSION}_${crypto.randomBytes(16).toString("hex")}`;
}

export function tierFromBachsReference(ref: string | null | undefined): PaidTier | null {
  if (!ref || !REFERENCE.test(ref)) return null;
  return ref.split("_")[1] as PaidTier;
}

/** Decimal string ("14900.00") → minor units, exact; null when malformed. */
export function decimalToMinor(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Hosted checkout URLs must be https on a Bachs host — never an open redirect. */
export function validCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "bachs.io" || url.hostname.endsWith(".bachs.io"));
  } catch {
    return false;
  }
}

export class BachsError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    /** True when the request may have reached Bachs (timeout/network/5xx). */
    readonly ambiguous: boolean,
  ) {
    super(message);
  }
}

type FetchImpl = typeof fetch;

/**
 * Bounded Bachs API call. POSTs carry the caller's deterministic
 * Idempotency-Key and are retried once on an ambiguous failure with the
 * SAME key and body, so a timeout cannot mint a second checkout. Errors
 * never include the key or the request body.
 */
export async function bachsRequest<T = any>(
  config: { environment: BachsEnvironment; apiKey: string },
  path: string,
  init: { method?: string; body?: unknown; idempotencyKey?: string } = {},
  fetchImpl: FetchImpl = fetch,
): Promise<T> {
  const method = init.method ?? "GET";
  const attempts = method === "GET" || init.idempotencyKey ? 2 : 1;
  let lastError: BachsError | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(`${HOSTS[config.environment]}/v1${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      lastError = new BachsError(
        error instanceof Error && error.name === "TimeoutError" ? "Bachs request timed out" : "Could not reach Bachs",
        null,
        true,
      );
      continue;
    }
    const json = (await res.json().catch(() => ({}))) as any;
    if (res.ok) return json as T;
    const message =
      typeof json?.message === "string" ? json.message.slice(0, 200) : `Bachs error ${res.status}`;
    lastError = new BachsError(message, res.status, res.status >= 500 || res.status === 408 || res.status === 429);
    if (!lastError.ambiguous) break;
  }
  throw lastError ?? new BachsError("Bachs request failed", null, true);
}

export type BachsSession = {
  checkout_id?: string;
  status?: string;
  payment_status?: string | null;
  amount?: string;
  currency?: string;
  reference?: string | null;
  payment_method?: string | null;
  billing_currency?: string | null;
  recurring?: unknown;
  customer?: { id?: string | null; email?: string | null } | null;
  customer_details?: { email?: string | null } | null;
  metadata?: Record<string, unknown> | null;
  charge?: { id?: string; charge_id?: string; status?: string } | null;
  completed_at?: string | null;
  created_at?: string;
};

export function chargeIdOf(session: BachsSession): string | null {
  const id = session.charge?.charge_id ?? session.charge?.id;
  return typeof id === "string" && id ? id : null;
}

export type BachsIntent = {
  reference: string;
  userId: string;
  email: string;
  tier: PaidTier;
  amountKobo: number;
  environment: BachsEnvironment;
  providerCheckoutId: string | null;
};

/**
 * Every check a completed session must pass to grant. Pure, asserted in
 * scripts/check-bachs.ts. The base amount/currency are checked exactly:
 * adaptive pricing may COLLECT another currency, but the session amount is
 * the NGN total we quoted, and anything less is underpayment.
 */
export function bachsMismatches(session: BachsSession, intent: BachsIntent): string[] {
  const problems: string[] = [];
  if (session.status !== "completed") problems.push("NOT_COMPLETED");
  if (session.payment_status !== "succeeded" && session.payment_status !== "paid") problems.push("NOT_PAID");
  if (session.reference !== intent.reference) problems.push("REFERENCE_MISMATCH");
  if (intent.providerCheckoutId && session.checkout_id !== intent.providerCheckoutId) problems.push("SESSION_MISMATCH");
  if (session.currency !== "NGN") problems.push("CURRENCY_MISMATCH");
  const amountMinor = decimalToMinor(session.amount);
  if (amountMinor === null || amountMinor < intent.amountKobo) problems.push("AMOUNT_MISMATCH");
  if (session.recurring) problems.push("RECURRING_NOT_ALLOWED");
  const email = (session.customer_details?.email ?? session.customer?.email ?? "").trim().toLowerCase();
  if (email && email !== intent.email.trim().toLowerCase()) problems.push("CUSTOMER_MISMATCH");
  const meta = session.metadata ?? {};
  if (meta.userId !== undefined && meta.userId !== intent.userId) problems.push("USER_MISMATCH");
  if (meta.tier !== undefined && meta.tier !== intent.tier) problems.push("TIER_MISMATCH");
  if (tierFromBachsReference(intent.reference) !== intent.tier) problems.push("TIER_MISMATCH");
  return [...new Set(problems)];
}

function requireConfig() {
  const config = bachsConfig();
  if (!config) throw new BachsError("Bachs is not configured", null, false);
  return config;
}

export type BachsUiMode = "hosted" | "embedded";

/** Elements script host per environment (docs: never mix with /bachs.js). */
export function bachsElementsScriptUrl(environment: BachsEnvironment): string {
  return environment === "live"
    ? "https://checkout.bachs.io/v1/bachs.js"
    : "https://sandbox-checkout.bachs.io/v1/bachs.js";
}

function bachsProductId(tier: PaidTier, environment: BachsEnvironment): string | undefined {
  return (
    process.env[tier === "PREMIUM" ? "BACHS_PREMIUM_PRODUCT_ID" : "BACHS_VIP_PRODUCT_ID"] ??
    (environment === "live"
      ? tier === "PREMIUM"
        ? "prod_fd7f7f171ebb4c08a30a"
        : "prod_7c1dc1916e844453837c"
      : undefined)
  );
}

/**
 * The checkout-session request body. Pure and asserted in check-bachs.ts:
 * the amount always comes from PLAN_PRICING (VIP 14900 / Premium 29900 NGN),
 * never the browser; embedded mode only adds ui_mode — pricing, reference,
 * metadata and success/cancel URLs are identical to hosted, so webhook
 * verification and exactly-once granting do not change.
 */
export function bachsSessionBody(input: {
  tier: PaidTier;
  email: string;
  userId: string;
  reference: string;
  site: string;
  uiMode: BachsUiMode;
  productId?: string;
}) {
  const amount = `${PLAN_PRICING[input.tier].ngn}.00`;
  return {
    ...(input.productId
      ? {
          product_cart: [
            {
              product_id: input.productId,
              quantity: 1,
              pricing: { price_type: "fixed", amount },
            },
          ],
        }
      : { pricing: { amount, currency: "NGN" } }),
    ...(input.uiMode === "embedded" ? { ui_mode: "embedded" } : {}),
    customer_bears_fee: false,
    customer: { email: input.email },
    reference: input.reference,
    metadata: { userId: input.userId, tier: input.tier, reference: input.reference, uiMode: input.uiMode },
    // Embedded: success_url is the 3DS/issuer return page (redirect_status
    // is a display hint only; the dashboard verify + webhook grant).
    success_url: `${input.site}/dashboard?paid=1&provider=bachs&reference=${input.reference}`,
    cancel_url: `${input.site}/pricing?checkout=cancelled`,
    expires_in_minutes: 60,
  };
}

async function createBachsSession(
  input: { tier: PaidTier; userId: string; email: string },
  uiMode: BachsUiMode,
) {
  const config = requireConfig();
  if (!config.checkoutEnabled) throw new BachsError("Bachs checkout is not enabled", null, false);
  if (uiMode === "embedded" && !bachsElementsEnabled()) {
    throw new BachsError("Bachs embedded checkout is not enabled", null, false);
  }
  const reference = newBachsReference(input.tier);
  const site = (process.env.NEXTAUTH_URL ?? "").replace(/\/$/, "");
  // Reserve the immutable intent BEFORE the external request.
  await prisma.paymentAttempt.create({
    data: {
      reference,
      provider: "BACHS",
      providerEnvironment: config.environment,
      userId: input.userId,
      tier: input.tier,
      status: "pending",
      category: classifyPaymentAttempt({ status: "pending" }),
      amountKobo: koboFor(input.tier),
      currency: "NGN",
      occurredAt: new Date(),
      source: "CHECKOUT",
    },
  });
  let created: {
    checkout_id?: string;
    checkout_url?: string | null;
    client_secret?: string;
    reference?: string | null;
  };
  try {
    created = await bachsRequest(config, "/checkout-sessions", {
      method: "POST",
      idempotencyKey: reference,
      body: bachsSessionBody({
        tier: input.tier,
        email: input.email,
        userId: input.userId,
        reference,
        site,
        uiMode,
        productId: bachsProductId(input.tier, config.environment),
      }),
    });
  } catch (error) {
    if (error instanceof BachsError && !error.ambiguous) {
      // Bachs definitively refused: no checkout exists for this intent.
      await prisma.paymentAttempt
        .update({ where: { reference }, data: { status: "failed", category: "GATEWAY_FAILURE", verifyError: error.message } })
        .catch(() => null);
    }
    // Ambiguous: the checkout may exist and may still be paid. The pending
    // intent stays, so the webhook/reconcile can grant it; the reference is
    // never reused (Bachs references are unique for good).
    throw error;
  }
  const valid =
    uiMode === "embedded"
      ? Boolean(created.checkout_id) &&
        typeof created.client_secret === "string" &&
        created.client_secret.length > 0 &&
        created.reference === reference
      : validCheckoutUrl(created.checkout_url) && Boolean(created.checkout_id) && created.reference === reference;
  if (!valid) {
    await prisma.paymentAttempt
      .update({ where: { reference }, data: { verifyError: "INVALID_CHECKOUT_RESPONSE" } })
      .catch(() => null);
    throw new BachsError("Bachs returned an invalid checkout", null, true);
  }
  await prisma.paymentAttempt.update({
    where: { reference },
    data: { providerCheckoutId: created.checkout_id },
  });
  return { created, reference, environment: config.environment };
}

export async function initializeBachs(input: { tier: PaidTier; userId: string; email: string }) {
  const { created, reference } = await createBachsSession(input, "hosted");
  return { link: created.checkout_url as string, reference };
}

/**
 * Embedded (Bachs Elements) session: returns only the client_secret the
 * browser needs to mount the Payment Element for THIS session, plus the
 * environment-matched script URL. The secret key never leaves the server;
 * granting still happens only via webhook/verify re-fetch, never from the
 * browser confirm result.
 */
export async function initializeBachsElements(input: { tier: PaidTier; userId: string; email: string }) {
  const { created, reference, environment } = await createBachsSession(input, "embedded");
  return {
    clientSecret: created.client_secret as string,
    checkoutId: created.checkout_id as string,
    reference,
    scriptUrl: bachsElementsScriptUrl(environment),
  };
}

export type BachsOutcome =
  | { outcome: "GRANTED" | "ALREADY_GRANTED" }
  | { outcome: "NOT_PAID"; status: string | null }
  | { outcome: "REJECTED"; problems: string[] }
  | { outcome: "VERIFICATION_FAILED"; message: string };

const TERMINAL_UNPAID = new Set(["expired", "cancelled"]);

/**
 * Verify one intent against Bachs and apply it. Used identically by the
 * payer's return, the webhook and reconciliation; the ledger claim in
 * grantPayment makes the race grant exactly once.
 */
export async function applyBachsCheckout(
  reference: string,
  source: "CALLBACK" | "WEBHOOK" | "RECONCILE",
  expectUserId?: string,
  checkoutIdHint?: string | null,
): Promise<BachsOutcome> {
  const tier = tierFromBachsReference(reference);
  if (!tier) return { outcome: "REJECTED", problems: ["NOT_OUR_REFERENCE"] };
  const row = await prisma.paymentAttempt.findUnique({
    where: { reference },
    select: {
      userId: true, tier: true, amountKobo: true, currency: true, status: true,
      provider: true, providerCheckoutId: true, providerPaymentId: true,
      providerEnvironment: true, entitlementGrantedAt: true,
    },
  });
  if (!row || row.provider !== "BACHS" || !row.userId || row.tier !== tier) {
    return { outcome: "REJECTED", problems: ["USER_MISMATCH"] };
  }
  if (expectUserId && row.userId !== expectUserId) return { outcome: "REJECTED", problems: ["USER_MISMATCH"] };
  if (row.entitlementGrantedAt) return { outcome: "ALREADY_GRANTED" };
  // A refunded/reversed payment is never resurrected by a stale success.
  if (row.status === "refunded" || row.status === "reversed") {
    return { outcome: "REJECTED", problems: ["ALREADY_REFUNDED"] };
  }
  const config = bachsConfig();
  if (!config) return { outcome: "VERIFICATION_FAILED", message: "Bachs is not configured" };
  if (row.providerEnvironment && row.providerEnvironment !== config.environment) {
    return { outcome: "REJECTED", problems: ["ENVIRONMENT_MISMATCH"] };
  }
  const checkoutId = row.providerCheckoutId ?? checkoutIdHint ?? null;
  if (!checkoutId) return { outcome: "NOT_PAID", status: "pending" };
  if (row.providerCheckoutId && checkoutIdHint && row.providerCheckoutId !== checkoutIdHint) {
    return { outcome: "REJECTED", problems: ["SESSION_MISMATCH"] };
  }

  let session: BachsSession;
  try {
    session = await bachsRequest<BachsSession>(config, `/checkout-sessions/${encodeURIComponent(checkoutId)}`);
  } catch (error) {
    return { outcome: "VERIFICATION_FAILED", message: error instanceof Error ? error.message : "Unknown error" };
  }
  if (!row.providerCheckoutId && session.reference === reference && session.checkout_id === checkoutId) {
    await prisma.paymentAttempt
      .update({ where: { reference }, data: { providerCheckoutId: checkoutId } })
      .catch(() => null);
  }

  const user = await prisma.user.findUnique({ where: { id: row.userId }, select: { email: true } });
  if (!user) return { outcome: "REJECTED", problems: ["USER_MISMATCH"] };
  const intent: BachsIntent = {
    reference,
    userId: row.userId,
    email: user.email,
    tier,
    amountKobo: row.amountKobo ?? koboFor(tier),
    environment: config.environment,
    providerCheckoutId: checkoutId,
  };

  if (session.status !== "completed") {
    const status = TERMINAL_UNPAID.has(session.status ?? "")
      ? "abandoned"
      : session.payment_status === "failed"
        ? "failed"
        : "pending";
    // Never overwrite a granted/refunded row with a stale unpaid state.
    await prisma.paymentAttempt
      .updateMany({
        where: { reference, entitlementGrantedAt: null, status: { notIn: ["refunded", "reversed", "success"] } },
        data: { status, category: classifyPaymentAttempt({ status }), channel: session.payment_method ?? undefined, source },
      })
      .catch(() => null);
    return { outcome: "NOT_PAID", status: session.status ?? null };
  }

  const problems = bachsMismatches(session, intent);
  const chargeId = chargeIdOf(session);
  if (chargeId) {
    const other = await prisma.paymentAttempt.findFirst({
      where: { providerPaymentId: chargeId, reference: { not: reference } },
      select: { reference: true },
    });
    if (other) problems.push("DUPLICATE_PAYMENT");
    if (row.providerPaymentId && row.providerPaymentId !== chargeId) problems.push("DUPLICATE_PAYMENT");
  }
  if (problems.length) {
    console.error("Bachs payment refused", { reference, problems });
    await prisma.paymentAttempt
      .update({ where: { reference }, data: { entitlementError: [...new Set(problems)].join(",") } })
      .catch(() => null);
    return { outcome: "REJECTED", problems: [...new Set(problems)] };
  }

  const occurredAt = session.completed_at ? new Date(session.completed_at) : new Date();
  const result = await grantPayment({
    reference,
    provider: "BACHS",
    userId: row.userId,
    tier,
    amountMinor: intent.amountKobo,
    currency: "NGN",
    channel: session.payment_method ?? null,
    occurredAt: Number.isNaN(occurredAt.getTime()) ? new Date() : occurredAt,
    source,
    providerCheckoutId: checkoutId,
    providerPaymentId: chargeId,
    providerEnvironment: config.environment,
  });
  return { outcome: result.outcome };
}

/**
 * Refund/dispute policy (explicit, default-safe):
 *   - refund.paid for the FULL quoted amount, or dispute.lost: the money is
 *     back with the customer, so the 30 days this payment bought are revoked
 *     (period end shortened by one paid period, never below now).
 *   - Partial refund, or an amount we cannot compare (settlement currency
 *     differs from the NGN quote): access is RETAINED and the row is flagged
 *     for admin review — we never guess at revocation.
 *   - dispute.created/updated: flag only; dispute.won: clear the flag.
 * Revocation only ever shortens a period this reference granted; a later
 * payment's extension is preserved by subtracting exactly one period.
 */
export function refundDecision(input: {
  refundedMinor: number | null;
  quotedMinor: number;
  currencyMatchesQuote: boolean;
}): "REVOKE" | "REVIEW" {
  if (!input.currencyMatchesQuote || input.refundedMinor === null) return "REVIEW";
  return input.refundedMinor >= input.quotedMinor ? "REVOKE" : "REVIEW";
}

async function revokeGrantedPeriod(reference: string, userId: string, now = new Date()): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const sub = await tx.subscription.findUnique({
      where: { userId },
      select: { currentPeriodEnd: true, lastPaymentRef: true },
    });
    if (!sub?.currentPeriodEnd || sub.currentPeriodEnd <= now) return false;
    const shortened = new Date(Math.max(now.getTime(), sub.currentPeriodEnd.getTime() - PAID_PERIOD_MS));
    const written = await tx.subscription.updateMany({
      where: { userId, currentPeriodEnd: sub.currentPeriodEnd },
      data: {
        currentPeriodEnd: shortened,
        ...(shortened <= now ? { status: "EXPIRED" } : {}),
      },
    });
    return written.count > 0;
  }).catch(() => false);
}

export type BachsEvent = {
  id?: string;
  type?: string;
  created_at?: string;
  organization_id?: string;
  data?: Record<string, any>;
};

/**
 * Process one verified webhook event. The PaymentEvent row is the dedupe
 * ledger; processing itself re-fetches state from Bachs before granting.
 * Returns the HTTP status the route should answer: 5xx only for transient
 * failures Bachs should retry.
 */
export async function processBachsEvent(event: BachsEvent): Promise<{ status: number; outcome: string }> {
  const config = bachsConfig();
  if (!config) return { status: 503, outcome: "NOT_CONFIGURED" };
  const eventId = typeof event.id === "string" ? event.id : "";
  const type = typeof event.type === "string" ? event.type : "";
  if (!eventId || !type) return { status: 400, outcome: "MALFORMED" };
  const data = event.data ?? {};
  const reference = typeof data.reference === "string" ? data.reference : null;
  const checkoutId = typeof data.checkout_id === "string" ? data.checkout_id : null;
  const chargeId =
    typeof data.charge_id === "string" ? data.charge_id : typeof data.charge?.id === "string" ? data.charge.id : null;

  const existing = await prisma.paymentEvent.findUnique({
    where: { provider_environment_eventId: { provider: "BACHS", environment: config.environment, eventId } },
    select: { id: true, status: true },
  }).catch(() => null);
  if (existing && existing.status !== "FAILED") return { status: 200, outcome: "DUPLICATE" };
  const record = existing
    ? await prisma.paymentEvent.update({ where: { id: existing.id }, data: { status: "RECEIVED", error: null } })
    : await prisma.paymentEvent.create({
        data: {
          provider: "BACHS",
          environment: config.environment,
          eventId,
          type,
          reference,
          providerCheckoutId: checkoutId,
          providerPaymentId: chargeId,
        },
      }).catch(async (error) => {
        if ((error as { code?: string })?.code === "P2002") return null; // concurrent delivery
        throw error;
      });
  if (!record) return { status: 200, outcome: "DUPLICATE" };

  const finish = async (status: string, outcome: string, http = 200, error?: string) => {
    await prisma.paymentEvent
      .update({ where: { id: record.id }, data: { status, error: error ?? null, processedAt: new Date() } })
      .catch(() => null);
    return { status: http, outcome };
  };

  try {
    if (type === "checkout.completed" || type === "collection.succeeded" || type === "checkout.expired" || type === "collection.failed" || type === "collection.underpaid") {
      if (!reference || !tierFromBachsReference(reference)) return finish("IGNORED", "NOT_OUR_REFERENCE");
      if (type === "collection.underpaid") {
        await prisma.paymentAttempt
          .updateMany({ where: { reference, entitlementGrantedAt: null }, data: { entitlementError: "UNDERPAID" } })
          .catch(() => null);
        return finish("PROCESSED", "UNDERPAID");
      }
      const result = await applyBachsCheckout(reference, "WEBHOOK", undefined, checkoutId);
      if (result.outcome === "VERIFICATION_FAILED") return finish("FAILED", result.outcome, 503, result.message);
      // Session not yet completed at Bachs: ask for a retry rather than
      // dropping a paid event on the floor (docs: answer 503, they resend).
      if (result.outcome === "NOT_PAID" && type !== "checkout.expired" && type !== "collection.failed" && result.status === "open") {
        return finish("FAILED", "NOT_YET_COMPLETED", 503);
      }
      return finish("PROCESSED", result.outcome);
    }

    if (type.startsWith("refund.") || type.startsWith("dispute.")) {
      const paymentId = chargeId ?? (typeof data.charge_id === "string" ? data.charge_id : null);
      if (!paymentId) return finish("IGNORED", "NO_CHARGE");
      const row = await prisma.paymentAttempt.findFirst({
        where: { provider: "BACHS", providerPaymentId: paymentId },
        select: { reference: true, userId: true, amountKobo: true, currency: true, entitlementGrantedAt: true },
      });
      if (!row) return finish("IGNORED", "UNKNOWN_CHARGE");
      if (type === "refund.paid") {
        // Refund amounts are in the settlement currency, which the event
        // does not name (docs: retrieve the refund to read its currency).
        // Never compare amounts across currencies: a partial refund in a
        // weaker currency could numerically exceed the NGN quote.
        let refundCurrency: string | null = typeof data.currency === "string" ? data.currency : null;
        let refundedRaw: unknown = data.refunded_amount ?? data.amount;
        const refundId = typeof data.refund_id === "string" ? data.refund_id : null;
        if (!refundCurrency && refundId) {
          try {
            const refund = await bachsRequest<any>(config, `/refunds/${encodeURIComponent(refundId)}`);
            refundCurrency = typeof refund?.currency === "string" ? refund.currency : null;
            refundedRaw = refund?.refunded_amount ?? refundedRaw;
            if (refund?.status && refund.status !== "success") return finish("IGNORED", "REFUND_NOT_SUCCESS");
          } catch (error) {
            return finish("FAILED", "REFUND_LOOKUP_FAILED", 503, error instanceof Error ? error.message : "Unknown error");
          }
        }
        const refundedNumber = Number(refundedRaw);
        const refundedMinor = Number.isFinite(refundedNumber) ? Math.round(refundedNumber * 100) : null;
        const decision = refundDecision({
          refundedMinor,
          quotedMinor: row.amountKobo ?? 0,
          currencyMatchesQuote: row.currency === "NGN" && refundCurrency === "NGN",
        });
        await prisma.paymentAttempt.update({
          where: { reference: row.reference },
          data: {
            status: "refunded",
            category: "SUCCESS",
            entitlementError: decision === "REVOKE" ? "REFUNDED" : "REFUND_REVIEW",
          },
        }).catch(() => null);
        if (decision === "REVOKE" && row.userId && row.entitlementGrantedAt) {
          await revokeGrantedPeriod(row.reference, row.userId);
        }
        return finish("PROCESSED", decision === "REVOKE" ? "REFUNDED_REVOKED" : "REFUND_REVIEW");
      }
      if (type === "dispute.lost") {
        await prisma.paymentAttempt.update({
          where: { reference: row.reference },
          data: { status: "reversed", entitlementError: "DISPUTE_LOST" },
        }).catch(() => null);
        if (row.userId && row.entitlementGrantedAt) await revokeGrantedPeriod(row.reference, row.userId);
        return finish("PROCESSED", "DISPUTE_LOST_REVOKED");
      }
      if (type === "dispute.won") {
        await prisma.paymentAttempt.updateMany({
          where: { reference: row.reference, entitlementError: "DISPUTE_OPEN" },
          data: { entitlementError: null },
        }).catch(() => null);
        return finish("PROCESSED", "DISPUTE_WON");
      }
      // refund.created/failed, dispute.created/updated/alert: flag, retain.
      await prisma.paymentAttempt.updateMany({
        where: { reference: row.reference, status: { notIn: ["refunded", "reversed"] } },
        data: { entitlementError: type.startsWith("dispute.") ? "DISPUTE_OPEN" : "REFUND_PENDING" },
      }).catch(() => null);
      return finish("PROCESSED", "FLAGGED");
    }

    return finish("IGNORED", "UNHANDLED_TYPE");
  } catch (error) {
    return finish("FAILED", "ERROR", 503, error instanceof Error ? error.message.slice(0, 200) : "Unknown error");
  }
}

export { verifyBachsWebhook };

/** Pending Bachs intents for reconciliation (oldest first, bounded). */
export async function pendingBachsReferences(limit = 50): Promise<string[]> {
  const rows = await prisma.paymentAttempt.findMany({
    where: { provider: "BACHS", status: "pending", entitlementGrantedAt: null, providerCheckoutId: { not: null } },
    orderBy: { occurredAt: "asc" },
    take: Math.min(Math.max(limit, 1), 200),
    select: { reference: true },
  });
  return rows.map((r) => r.reference);
}
