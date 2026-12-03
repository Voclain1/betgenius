import { NextRequest } from "next/server";
import { json, readJson, requireAccount } from "@/lib/accountApi";
import { prisma } from "@/lib/prisma";
import { FollowError, addFollow, removeFollow } from "@/lib/follows";
import { FollowInput, UnfollowInput } from "@/lib/personalization";

// Per-user data: never statically rendered or cached.
export const dynamic = "force-dynamic";

/*
 * Every response from this route, errors included, goes through the shared
 * account helpers, so all of them carry `cache-control: private, no-store`.
 * The gate is requireAccount: session (401), then origin (403, writes), then
 * the per-user write limit (429) — the same order, status codes and
 * `follows:<userId>` budget this route used before.
 */

export async function GET(req: NextRequest) {
  const auth = await requireAccount(req, { write: false, scope: "follows" });
  if (!auth.ok) return auth.response!;
  const follows = await prisma.userFollow.findMany({ where: { userId: auth.userId }, orderBy: { createdAt: "desc" } });
  return json({ follows });
}

export async function POST(req: NextRequest) {
  const auth = await requireAccount(req, { write: true, scope: "follows" });
  if (!auth.ok) return auth.response!;
  const parsed = FollowInput.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Invalid follow target" }, 400);
  try {
    const { follow, created } = await addFollow(auth.userId, parsed.data);
    // 201 for a repeat as well, as before: callers only look at ok.
    return json({ follow, created }, 201);
  } catch (e) {
    if (e instanceof FollowError) return json({ error: e.message }, e.status);
    console.error("[follows] add failed", e instanceof Error ? e.message : e);
    return json({ error: "Could not update follow" }, 500);
  }
}

export async function DELETE(req: NextRequest) {
  const auth = await requireAccount(req, { write: true, scope: "follows" });
  if (!auth.ok) return auth.response!;
  const parsed = UnfollowInput.safeParse(await readJson(req));
  if (!parsed.success) return json({ error: "Invalid target" }, 400);
  try {
    return json({ ok: true, removed: await removeFollow(auth.userId, parsed.data) });
  } catch (e) {
    console.error("[follows] remove failed", e instanceof Error ? e.message : e);
    return json({ error: "Could not update follow" }, 500);
  }
}
