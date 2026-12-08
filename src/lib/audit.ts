import { prisma } from "@/lib/prisma";

/**
 * Append-only audit trail for the admin area (model AuditLog).
 *
 * WHY. When something odd shows up in /admin — a role nobody remembers
 * granting, a banner nobody approved — the database alone says WHAT is there
 * but not WHO put it there or from where. Every privileged change now leaves a
 * row naming the actor (as the server resolved them, never as the client
 * claimed) and the address the request came from.
 *
 * NEVER BLOCKS, NEVER THROWS. An audit failure must not stop an admin doing
 * their job, and must not turn a sign-in into an error. A failed write is
 * logged to the server console and swallowed. The same holds if the table has
 * not been pushed yet (`prisma db push`), so deploying this ahead of the push
 * is safe — it just records nothing until the table exists.
 *
 * Never put secrets, password material or full request bodies in `detail`.
 */
export type AuditEntry = {
  action: string;
  actorId?: string | null;
  actorEmail?: string | null;
  targetType?: string;
  targetId?: string | null;
  detail?: Record<string, unknown>;
  /** The incoming request (or NextAuth's request-like object) — read for ip and user agent only. */
  req?: { headers?: Headers | Record<string, unknown> } | null;
};

type HeaderSource = Headers | Record<string, unknown> | null | undefined;

function header(headers: HeaderSource, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const v = (headers as Record<string, unknown>)[name] ?? (headers as Record<string, unknown>)[name.toLowerCase()];
  if (Array.isArray(v)) return typeof v[0] === "string" ? v[0] : null;
  return typeof v === "string" ? v : null;
}

/**
 * The caller's address: the first entry of X-Forwarded-For (Caddy sets it from
 * the real peer), then X-Real-IP. Null when neither is present.
 *
 * This is evidence and a throttle key, not an access-control decision — a
 * client that reaches the app directly can write its own header.
 */
export function clientIp(headers: HeaderSource): string | null {
  const forwarded = header(headers, "x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || header(headers, "x-real-ip")?.trim() || null;
  return ip ? ip.slice(0, 64) : null;
}

export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    const headers = entry.req?.headers;
    await prisma.auditLog.create({
      data: {
        action: entry.action,
        actorId: entry.actorId ?? null,
        actorEmail: entry.actorEmail ?? null,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        detail: (entry.detail as object | undefined) ?? undefined,
        ip: clientIp(headers),
        userAgent: header(headers, "user-agent")?.slice(0, 300) ?? null,
      },
    });
  } catch (error) {
    console.error("[audit] could not record", entry.action, error instanceof Error ? error.message : error);
  }
}
