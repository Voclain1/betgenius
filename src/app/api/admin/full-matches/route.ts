import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { dismissWaiting, FullMatchError, loadFullMatchQueue, replacePublished } from "@/lib/fullMatches";
import { DuplicateReviewRequired, explainRelation } from "@/lib/duplicatePublication";
import { FREE_SINGLE_CAP_MESSAGE, isFreeSingleCapError } from "@/lib/freeSingleCap";
import { KickoffPassedError } from "@/lib/predictions";

/** Picks waiting on matches that already show their two free picks, grouped by match. */
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  return NextResponse.json({ matches: await loadFullMatchQueue(new Date()) });
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("DISMISS"), ids: z.array(z.string().min(1)).min(1).max(50) }),
  z.object({ action: z.literal("REPLACE"), id: z.string().min(1), replaceId: z.string().min(1) }),
]);

/** DISMISS archives waiting picks (they are gone); REPLACE swaps one in for a published pick, atomically. */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Send DISMISS with ids, or REPLACE with id and replaceId." }, { status: 400 });
  const actor = session!.user.id;
  if (parsed.data.action === "DISMISS") {
    const failed: { id: string; error: string }[] = [];
    for (const id of parsed.data.ids) {
      try { await dismissWaiting(id, actor); } catch (e) { failed.push({ id, error: e instanceof Error ? e.message : String(e) }); }
    }
    return NextResponse.json({ dismissed: parsed.data.ids.length - failed.length, failed });
  }
  try {
    await replacePublished(parsed.data.id, parsed.data.replaceId, actor);
    return NextResponse.json({ replaced: true });
  } catch (e) {
    if (e instanceof FullMatchError) return NextResponse.json({ error: e.message }, { status: e.status });
    if (e instanceof DuplicateReviewRequired)
      return NextResponse.json({ error: `Not replaced: ${explainRelation(e.review.relation)} Replace that pick instead, or dismiss this one.` }, { status: 409 });
    if (isFreeSingleCapError(e)) return NextResponse.json({ error: FREE_SINGLE_CAP_MESSAGE }, { status: 409 });
    if (e instanceof KickoffPassedError) return NextResponse.json({ error: "The match has kicked off; nothing was changed." }, { status: 409 });
    if ((e as Error)?.message === "REPLACEMENT_TARGET_CHANGED" || (e as Error)?.message === "REVIEW_STATE_CHANGED")
      return NextResponse.json({ error: "Something on this match changed while you were deciding; nothing was changed. Reload and try again." }, { status: 409 });
    throw e;
  }
}
