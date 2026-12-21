import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { testProvider } from "@/lib/ai/providerTest";
import { z } from "zod";

// One tiny real completion to the named provider. Admin only; the
// per-provider cooldown lives in providerTest.ts. Writes nothing: no
// prediction, no AIJob row, so generation stats stay clean.
export const maxDuration = 120;

const Body = z.object({ provider: z.enum(["anthropic", "gemini", "openai", "groq"]) });

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Unknown provider" }, { status: 400 });

  const result = await testProvider(parsed.data.provider);
  if (!result) return NextResponse.json({ error: "Unknown provider" }, { status: 400 });
  return NextResponse.json(result);
}
