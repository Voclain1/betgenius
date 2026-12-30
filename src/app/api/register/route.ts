import { NextResponse } from "next/server";
import { RegistrationBody } from "@/lib/registration";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { clientIp } from "@/lib/audit";
import { signupAllowed } from "@/lib/authThrottle";
import { claimReferralFromCookieHeader, ensureReferralCode } from "@/lib/referralService";

export async function POST(req: Request) {
  const limit = signupAllowed(clientIp(req.headers));
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Too many sign-up attempts from this connection. Please try again later." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }
  const parsed = RegistrationBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const { email, password, name } = parsed.data;

  const exists = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
  if (exists) return NextResponse.json({ error: "Email already in use" }, { status: 409 });

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({
    data: {
      email: email.toLowerCase(),
      name,
      passwordHash,
      subscription: { create: { tier: "FREE", status: "ACTIVE" } },
    },
  });
  // Member referral: attribute this sign-up to the /r/[code] link that
  // brought them, if any, and mint their own code so they can invite from
  // day one. Best-effort — a referral failure must never fail a sign-up
  // that has already succeeded. See docs/REFERRAL.md.
  try {
    await claimReferralFromCookieHeader(user.id, req.headers.get("cookie"));
    await ensureReferralCode(user.id);
  } catch (error) {
    console.error("[referral] register claim failed", error);
  }
  return NextResponse.json({ id: user.id, email: user.email });
}
