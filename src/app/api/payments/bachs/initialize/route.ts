import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { hasValidMutationOrigin } from "@/lib/requestSecurity";
import { enabledMethods } from "@/lib/payments/methods";
import { initializeBachs, initializeBachsElements } from "@/lib/payments/bachs";

const Body = z.object({ tier: z.enum(["VIP", "PREMIUM"]), uiMode: z.enum(["hosted", "embedded"]).optional() });

/** Starts a Bachs checkout. Tier only: the price comes from lib/pricing. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthenticated" }, { status: 401 });
  if (!hasValidMutationOrigin(req)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  if (!enabledMethods().includes("BACHS")) return NextResponse.json({ error: "Bachs isn't available right now." }, { status: 400 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose a plan." }, { status: 400 });
  try {
    const input = { tier: parsed.data.tier, userId: session.user.id, email: session.user.email! };
    if (parsed.data.uiMode === "embedded") {
      // Client secret for this one server-priced session only; the secret
      // key never leaves the server. Flag off -> error, client falls back
      // to the hosted redirect below.
      const embedded = await initializeBachsElements(input);
      return NextResponse.json(embedded);
    }
    const { link } = await initializeBachs(input);
    return NextResponse.json({ authorization_url: link });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown Bachs error";
    console.error("Bachs checkout failed", { code: "INITIALIZE_FAILED", message });
    return NextResponse.json({ error: `Could not start checkout: ${message}` }, { status: 502 });
  }
}
