import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isSuperAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { hasValidMutationOrigin } from "@/lib/requestSecurity";
import { z } from "zod";

const Body = z.object({ action: z.enum(["APPROVE", "REVOKE"]) });

/**
 * Approve a nomination (ADMIN_PENDING -> ADMIN) or revoke an admin (-> USER).
 *
 * A SUPER_ADMIN's role is never changed here, and nobody changes their own:
 * this endpoint can no longer be used to demote a super admin, and a super
 * admin cannot be talked into revoking themselves out of the account.
 * SUPER_ADMIN is granted only by `prisma/seed.ts` or directly in the database.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!isSuperAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasValidMutationOrigin(req)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const target = await prisma.user.findUnique({ where: { id: params.id }, select: { id: true, email: true, role: true } });
  if (!target) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (target.role === "SUPER_ADMIN") return NextResponse.json({ error: "A super admin's role cannot be changed here" }, { status: 403 });
  if (target.id === session!.user.id) return NextResponse.json({ error: "You cannot change your own role" }, { status: 403 });

  const approve = parsed.data.action === "APPROVE";
  if (approve && target.role !== "ADMIN_PENDING") return NextResponse.json({ error: "Only a pending nomination can be approved" }, { status: 409 });
  if (!approve && target.role !== "ADMIN" && target.role !== "ADMIN_PENDING") return NextResponse.json({ error: "That user is not an admin" }, { status: 409 });

  const role = approve ? "ADMIN" : "USER";
  const user = await prisma.user.update({ where: { id: target.id }, data: { role }, select: { id: true, email: true, role: true } });
  await recordAudit({
    action: approve ? "ROLE_APPROVE" : "ROLE_REVOKE",
    actorId: session!.user.id,
    actorEmail: session!.user.email,
    targetType: "User",
    targetId: target.id,
    detail: { email: target.email, from: target.role, to: role },
    req,
  });
  return NextResponse.json({ user });
}
