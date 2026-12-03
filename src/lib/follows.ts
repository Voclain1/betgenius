/**
 * Follow writes (/api/follows). The database half; the route owns auth, origin
 * and rate limits, and passes the server-resolved userId.
 *
 * TEAM and LEAGUE follows are the favourites /api/preferences also writes, so
 * they go through the SAME lookups (resolveTeams / resolveLeagues): an id the
 * site does not cover is refused, the key is stored in its canonical spelling
 * (the decimal id, which is what notification fan-out matches on), and the
 * label is the canonical name rather than whatever the client sent.
 *
 * Removal is deliberately more forgiving than creation. Follows made before
 * this validation existed may hold a non-canonical key ("0123"), an id no
 * longer resolvable, or a category that has since been renamed; the owner must
 * still be able to remove every one of them.
 */
import type { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { PREDICTION_CATEGORIES } from "@/lib/enums";
import { FollowInput, MAX_FOLLOWS, UnfollowInput, canonicalProviderKey, providerIdOfKey, type FollowInputValue } from "@/lib/personalization";
import { resolveLeagues, resolveTeams } from "@/lib/personalizationData";

export class FollowError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Validate and normalise a follow to what is stored: canonical key, canonical label for teams and competitions. */
async function resolveTarget(v: FollowInputValue): Promise<{ targetKey: string; label: string | undefined }> {
  if (v.targetType === "TEAM" || v.targetType === "LEAGUE") {
    const key = canonicalProviderKey(v.targetKey);
    if (!key) throw new FollowError("Invalid follow target", 400);
    const id = Number(key);
    const names = v.targetType === "TEAM" ? await resolveTeams([id]) : await resolveLeagues([id]);
    const name = names.get(id);
    if (!name) throw new FollowError(v.targetType === "TEAM" ? "Team not recognised" : "Competition not recognised", 400);
    return { targetKey: key, label: name };
  }
  if (v.targetType === "CATEGORY") {
    if (!(PREDICTION_CATEGORIES as readonly string[]).includes(v.targetKey)) throw new FollowError("Invalid follow target", 400);
    return { targetKey: v.targetKey, label: v.label };
  }
  const published = await prisma.prediction.findFirst({ where: { id: v.targetKey, status: "PUBLISHED" }, select: { id: true } });
  if (!published) throw new FollowError("Invalid follow target", 400);
  return { targetKey: v.targetKey, label: v.label };
}

/**
 * Follow something. Idempotent: repeating it changes nothing but the label.
 * A legacy row for the same team or competition under a non-canonical key is
 * rewritten to the canonical key rather than duplicated.
 */
export async function addFollow(userId: string, input: FollowInputValue) {
  const { targetType } = input;
  const { targetKey, label } = await resolveTarget(input);

  const sameTarget = async () => {
    const rows = await prisma.userFollow.findMany({ where: { userId, targetType }, select: { id: true, targetKey: true } });
    if (targetType !== "TEAM" && targetType !== "LEAGUE") return rows.filter((r) => r.targetKey === targetKey);
    const id = Number(targetKey);
    return rows.filter((r) => providerIdOfKey(r.targetKey) === id);
  };

  const existing = await sameTarget();
  if (existing.length === 0 && (await prisma.userFollow.count({ where: { userId } })) >= MAX_FOLLOWS) {
    throw new FollowError(`You can follow up to ${MAX_FOLLOWS} items`, 409);
  }
  const canonicalRow = existing.find((r) => r.targetKey === targetKey);
  const legacyRow = existing.find((r) => r.targetKey !== targetKey);

  try {
    if (canonicalRow) {
      const follow = await prisma.userFollow.update({ where: { id: canonicalRow.id }, data: { label } });
      return { follow, created: false };
    }
    if (legacyRow) {
      const follow = await prisma.userFollow.update({ where: { id: legacyRow.id }, data: { targetKey, label } });
      return { follow, created: false };
    }
    const follow = await prisma.userFollow.create({ data: { userId, targetType, targetKey, label } });
    return { follow, created: true };
  } catch (e) {
    // A concurrent identical request won the unique key: return its row.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const follow = await prisma.userFollow.findUnique({ where: { userId_targetType_targetKey: { userId, targetType, targetKey } } });
      if (follow) return { follow, created: false };
    }
    throw e;
  }
}

/**
 * Unfollow. Owner-scoped, and not validated against the live catalogue: the
 * exact stored key always matches, and for a team or competition so does any
 * other spelling of the same id. Returns how many rows were removed.
 */
export async function removeFollow(userId: string, input: z.infer<typeof UnfollowInput>): Promise<number> {
  const { targetType, targetKey } = input;
  const rows = await prisma.userFollow.findMany({ where: { userId, targetType }, select: { id: true, targetKey: true } });
  const wanted = targetType === "TEAM" || targetType === "LEAGUE" ? providerIdOfKey(targetKey) : null;
  const ids = rows.filter((r) => r.targetKey === targetKey || (wanted !== null && providerIdOfKey(r.targetKey) === wanted)).map((r) => r.id);
  if (!ids.length) return 0;
  return (await prisma.userFollow.deleteMany({ where: { userId, id: { in: ids } } })).count;
}
