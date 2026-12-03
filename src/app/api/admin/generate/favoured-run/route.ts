import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { attributeApiJob } from "@/lib/football/usage";
import { isAdmin } from "@/lib/access";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { runFavouredResultPass } from "@/lib/generation/favouredRun";
import { JOB_FAVOURED_RESULT, recordRouteRun } from "@/lib/jobRuns";

/**
 * Favoured-result pass (src/lib/favouredResultPass.ts): a Match Winner, Draw
 * No Bet, Win Either Half or team-goals pick for the next big-club match.
 * Scheduled beside the early lane; an administrator may also run it by hand.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 120;
const Query = z.object({ limit: z.coerce.number().int().min(1).max(2).default(1) });

async function handle(req: Request) {
  const scheduler = Boolean(process.env.CRON_SECRET && req.headers.get("authorization") === "Bearer " + process.env.CRON_SECRET);
  const session = await getServerSession(authOptions);
  if (!scheduler && !isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const query = Query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!query.success) return NextResponse.json({ error: query.error.flatten() }, { status: 400 });
  const actorId = session?.user.id ?? (await prisma.user.findFirst({
    where: { role: { in: ["SUPER_ADMIN", "ADMIN"] } }, orderBy: { createdAt: "asc" }, select: { id: true },
  }))?.id;
  if (!actorId) return NextResponse.json({ error: "Missing admin author" }, { status: 503 });
  try {
    return NextResponse.json(await runFavouredResultPass({ authorId: actorId, limit: query.data.limit }));
  } catch (error) {
    console.error("[favoured-result-pass]", error);
    return NextResponse.json({ error: "Favoured-result pass failed" }, { status: 500 });
  }
}

async function run(req: Request) {
  const started = Date.now();
  const response = await handle(req);
  await recordRouteRun(JOB_FAVOURED_RESULT, response, started, (p) => p?.summary ?? p?.error ?? "status " + response.status);
  return response;
}

export const GET = attributeApiJob("favoured-result-pass", run);
export const POST = attributeApiJob("favoured-result-pass", run);
