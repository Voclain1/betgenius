import { rateLimit, type RateLimitResult } from "@/lib/rateLimit";

/**
 * Budgets for the unauthenticated account endpoints. Same in-process counter
 * as the rest of src/lib/rateLimit.ts (one long-lived server on the VPS).
 *
 * Every function takes the caller's address from clientIp() and skips the
 * address check when there is none, rather than pooling every address-less
 * request into one shared bucket that would lock real people out.
 *
 *   signup               5 per address per hour. Scripted signups (the 15-20
 *                        near-identical accounts) are the target; a household
 *                        or an office sharing one address rarely needs more.
 *   reset request        5 per address per 15 min, and 3 per email per hour,
 *                        so nobody can use the form to flood a victim's inbox.
 *   reset completion     10 per address per 15 min.
 */
const ok: RateLimitResult = { ok: true };

export function signupAllowed(ip: string | null): RateLimitResult {
  return ip ? rateLimit(`signup:${ip}`, 5, 60 * 60_000) : ok;
}

export function resetRequestAllowed(ip: string | null, email: string): RateLimitResult {
  const byEmail = rateLimit(`reset-email:${email.trim().toLowerCase()}`, 3, 60 * 60_000);
  if (!byEmail.ok) return byEmail;
  return ip ? rateLimit(`reset-ip:${ip}`, 5, 15 * 60_000) : ok;
}

export function resetCompleteAllowed(ip: string | null): RateLimitResult {
  return ip ? rateLimit(`reset-done:${ip}`, 10, 15 * 60_000) : ok;
}
