import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { sendPaidAlertTest } from "@/lib/paidOpsAlert";

export async function POST() {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const r = await sendPaidAlertTest();
  return NextResponse.json(r, { status: r.ok ? 200 : 400 });
}
