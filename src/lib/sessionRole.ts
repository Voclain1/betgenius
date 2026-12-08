import type { Role } from "@/lib/enums";

/**
 * The role a session is allowed to act with RIGHT NOW.
 *
 * The session token is a signed snapshot taken at sign-in and lives 30 days.
 * Trusting its `role` claim meant that revoking an admin did nothing until the
 * token expired, and that a token minted with a leaked signing secret could
 * claim SUPER_ADMIN for any id. So the role is re-read from the database every
 * time the session is read; the token's own claim is never the authority.
 *
 *   - user found            -> the database's role
 *   - user row gone         -> "USER" (a deleted account keeps no privilege)
 *   - database unreachable  -> "USER" (fail CLOSED: an outage must not leave a
 *                              stale admin claim standing; the admin simply
 *                              sees "Forbidden" until the database is back)
 */
export type RoleLoader = (userId: string) => Promise<string | null | undefined>;

const ROLES: ReadonlySet<string> = new Set(["USER", "ADMIN_PENDING", "ADMIN", "SUPER_ADMIN"]);

export async function currentRole(userId: string, load: RoleLoader): Promise<Role> {
  try {
    const role = await load(userId);
    return role && ROLES.has(role) ? (role as Role) : "USER";
  } catch (error) {
    console.error("[auth] role lookup failed; treating the session as USER", error instanceof Error ? error.message : error);
    return "USER";
  }
}
