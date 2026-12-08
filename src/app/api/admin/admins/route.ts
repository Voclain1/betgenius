import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions } from "@/lib/auth";
import { isAdmin, isSuperAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { recordAudit } from "@/lib/audit";
import { hasValidMutationOrigin } from "@/lib/requestSecurity";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const admins = await prisma.user.findMany({
    where: { role: { in: ["ADMIN", "ADMIN_PENDING", "SUPER_ADMIN"] } },
    orderBy: { createdAt: "desc" },
    select: { id: true, email: true, name: true, role: true, createdAt: true },
  });
  return NextResponse.json({ admins });
}

const Nominate = z.object({ email: z.string().trim().email() });

/**
 * SUPER_ADMIN can nominate an ordinary user for admin (role USER -> ADMIN_PENDING).
 *
 * Only a plain USER can be nominated. Nominating an existing admin or super
 * admin used to overwrite their role with ADMIN_PENDING — a way to strip a
 * super admin of access by typing their address — so it is refused now.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!isSuperAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasValidMutationOrigin(req)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  const parsed = Nominate.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a valid email address" }, { status: 400 });

  const target = await prisma.user.findUnique({
    where: { email: parsed.data.email.toLowerCase() },
    select: { id: true, email: true, role: true },
  });
  if (!target) return NextResponse.json({ error: "No user with that email" }, { status: 404 });
  if (target.role !== "USER") return NextResponse.json({ error: `That user is already ${target.role}` }, { status: 409 });

  const user = await prisma.user.update({ where: { id: target.id }, data: { role: "ADMIN_PENDING" }, select: { id: true, email: true, role: true } });
  await recordAudit({
    action: "ROLE_NOMINATE",
    actorId: session!.user.id,
    actorEmail: session!.user.email,
    targetType: "User",
    targetId: target.id,
    detail: { email: target.email, from: target.role, to: "ADMIN_PENDING" },
    req,
  });
  return NextResponse.json({ user });
}
