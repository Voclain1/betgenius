import { NextRequest, NextResponse } from "next/server";
import { normalizeReferralCode, REFERRAL_COOKIE, REFERRAL_COOKIE_MAX_AGE_SECONDS } from "@/lib/referral";

export const dynamic = "force-dynamic";

/**
 * A member's invite link: betgenius.ng/r/BG-XXXXXX.
 *
 * Remembers the code in a first-party cookie for 30 days and sends the
 * visitor to registration. The cookie is the whole mechanism — claiming
 * happens server-side at sign-up (register route, Google createUser / One
 * Tap, dashboard fallback) against the account actually created, so
 * editing the cookie can only attribute your own new account to someone
 * else, which is the point of the link. An unrecognisable code sets
 * nothing and still lands on registration: a mistyped invite must never
 * be a dead end.
 *
 * No database read here: whether the code belongs to a member is decided
 * at claim time, and this route stays a cheap redirect that cannot leak
 * which codes exist.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  const code = normalizeReferralCode(raw);
  const res = NextResponse.redirect(new URL("/register", req.url));
  if (code) {
    res.cookies.set(REFERRAL_COOKIE, code, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: REFERRAL_COOKIE_MAX_AGE_SECONDS,
      secure: req.nextUrl.protocol === "https:",
    });
  }
  return res;
}
