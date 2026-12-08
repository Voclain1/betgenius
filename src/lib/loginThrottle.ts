/**
 * Brute-force throttle for password sign-in.
 *
 * Counts FAILED attempts only, in three overlapping windows, so a person who
 * mistypes twice is never affected but a script guessing passwords is stopped:
 *
 *   per email + address   5 failures / 15 min   (the ordinary typo budget)
 *   per address          30 failures / 15 min   (one machine trying many accounts)
 *   per email            20 failures / 15 min   (many machines, one account)
 *
 * In-process memory, like src/lib/rateLimit.ts and for the same reason:
 * production is one long-lived server, so a per-process counter is a real
 * limit; on several instances it degrades to a per-instance limit.
 *
 * KNOWN TRADE-OFF. The per-email window means someone who knows an admin's
 * address can keep that account locked out of password sign-in by failing 20
 * times from anywhere, 15 minutes at a time. That is accepted: it costs the
 * owner a wait, where no limit at all costs them the account. Google sign-in
 * is not affected.
 *
 * A locked sign-in is reported exactly like a wrong password, so the response
 * does not tell an attacker the throttle was reached or which window it was.
 */
export const LOGIN_WINDOW_MS = 15 * 60_000;
export const LOGIN_LIMITS = { emailAndIp: 5, ip: 30, email: 20 } as const;

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
const MAX_KEYS = 20_000;

const keys = (email: string, ip: string | null) => {
  const e = email.trim().toLowerCase();
  const a = ip ?? "unknown";
  return [
    { key: `ei:${e}|${a}`, limit: LOGIN_LIMITS.emailAndIp },
    { key: `ip:${a}`, limit: LOGIN_LIMITS.ip },
    { key: `e:${e}`, limit: LOGIN_LIMITS.email },
  ];
};

function live(key: string, now: number): Bucket | undefined {
  const b = buckets.get(key);
  if (b && b.resetAt <= now) {
    buckets.delete(key);
    return undefined;
  }
  return b;
}

/** True when any of the three windows is already used up. Does not count anything. */
export function isLoginLocked(email: string, ip: string | null, now: number = Date.now()): boolean {
  return keys(email, ip).some(({ key, limit }) => (live(key, now)?.count ?? 0) >= limit);
}

/** Count one failed attempt. Returns true when this failure is the one that locked a window. */
export function recordLoginFailure(email: string, ip: string | null, now: number = Date.now()): boolean {
  let newlyLocked = false;
  for (const { key, limit } of keys(email, ip)) {
    let b = live(key, now);
    if (!b) {
      if (buckets.size >= MAX_KEYS) {
        for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
        if (buckets.size >= MAX_KEYS) buckets.delete(buckets.keys().next().value as string);
      }
      b = { count: 0, resetAt: now + LOGIN_WINDOW_MS };
      buckets.set(key, b);
    }
    b.count += 1;
    if (b.count === limit) newlyLocked = true;
  }
  return newlyLocked;
}

/** A correct password clears only the typo budget for that person on that machine. */
export function recordLoginSuccess(email: string, ip: string | null): void {
  buckets.delete(keys(email, ip)[0].key);
}

/** Test hook. */
export function resetLoginThrottle(): void {
  buckets.clear();
}
