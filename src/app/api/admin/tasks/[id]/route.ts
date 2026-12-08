import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { hasValidMutationOrigin } from "@/lib/requestSecurity";
import type { NextRequest } from "next/server";

const Body = z.object({
  status: z.enum(["OPEN", "IN_PROGRESS", "DONE"]).optional(),
  assignedToId: z.string().nullable().optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (!hasValidMutationOrigin(req)) return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const existing = await prisma.adminTask.findUnique({ where: { id: params.id }, select: { id: true } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const t = await prisma.adminTask.update({ where: { id: params.id }, data: parsed.data });
  await recordAudit({
    action: "TASK_UPDATE",
    actorId: session!.user.id,
    actorEmail: session!.user.email,
    targetType: "AdminTask",
    targetId: t.id,
    detail: { status: parsed.data.status ?? null, assignedToId: parsed.data.assignedToId },
    req,
  });
  return NextResponse.json({ task: t });
}
