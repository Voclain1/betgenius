import { NextResponse } from "next/server";
import { bachsConfig } from "@/lib/payments/methods";
import { processBachsEvent, verifyBachsWebhook } from "@/lib/payments/bachs";

/**
 * Bachs webhook. The raw body is verified (V2 signature, replay window,
 * rotation) before any parsing; a valid signature alone grants nothing —
 * processing re-fetches the checkout session from Bachs and checks it
 * against the reserved intent. Transient failures answer 503 so Bachs
 * retries; forged deliveries answer 400 and are not retried.
 */
export async function POST(req: Request) {
  const config = bachsConfig();
  if (!config) return NextResponse.json({ error: "Not configured" }, { status: 503 });
  const raw = Buffer.from(await req.arrayBuffer());
  if (!verifyBachsWebhook(raw, req.headers, config.webhookSecret)) {
    return NextResponse.json({ error: "Bad signature" }, { status: 400 });
  }
  let event: unknown;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Bad payload" }, { status: 400 });
  }
  const result = await processBachsEvent(event as Parameters<typeof processBachsEvent>[0]);
  return NextResponse.json({ received: result.status < 300, outcome: result.outcome }, { status: result.status });
}
