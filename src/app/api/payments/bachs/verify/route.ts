import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { applyBachsCheckout } from "@/lib/payments/bachs";

const Body = z.object({ reference: z.string().regex(/^bc_(VIP|PREMIUM)_(?:p3_(?:14d|30d|6mo|1yr)_|p2_)?[0-9a-f]{32}$/) });

/**
 * The payer's return from Bachs. Arriving here grants nothing by itself:
 * the session is re-fetched from Bachs and checked against the reserved
 * intent, and the payment must belong to the signed-in user. The webhook
 * does the same independently.
 */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ activated: false, paymentStatus: "unconfirmed" });
  const result = await applyBachsCheckout(parsed.data.reference, "CALLBACK", session.user.id);
  switch (result.outcome) {
    case "GRANTED":
    case "ALREADY_GRANTED":
      return NextResponse.json({ activated: true });
    case "NOT_PAID":
      return NextResponse.json({
        activated: false,
        paymentStatus: result.status === "expired" || result.status === "cancelled" ? "not_completed" : "pending",
      });
    case "VERIFICATION_FAILED":
      return NextResponse.json({ activated: false, error: "Could not reach Bachs" }, { status: 502 });
    default:
      return NextResponse.json({ activated: false, paymentStatus: "unconfirmed" });
  }
}
