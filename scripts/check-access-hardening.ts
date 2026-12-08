/**
 * Asserts the access-hardening rules that must not quietly regress:
 *   - password sign-in throttles after repeated FAILURES, and only those;
 *   - the role a session acts with comes from the database, fails closed;
 *   - clientIp reads the forwarded address from both header shapes.
 * No database needed.
 *
 * Run: npx tsx scripts/check-access-hardening.ts
 */
export {};
import { isLoginLocked, recordLoginFailure, recordLoginSuccess, resetLoginThrottle, LOGIN_LIMITS, LOGIN_WINDOW_MS } from "../src/lib/loginThrottle";
import { currentRole } from "../src/lib/sessionRole";
import { clientIp } from "../src/lib/audit";

let failures = 0;
const check = (label: string, ok: boolean) => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); };

async function main() {
  // ── throttle ──
  resetLoginThrottle();
  const t0 = 1_000_000;
  check("fresh email is not locked", !isLoginLocked("a@x.com", "1.1.1.1", t0));
  for (let i = 0; i < LOGIN_LIMITS.emailAndIp - 1; i++) recordLoginFailure("a@x.com", "1.1.1.1", t0);
  check("one below the limit is still allowed", !isLoginLocked("a@x.com", "1.1.1.1", t0));
  const locked = recordLoginFailure("a@x.com", "1.1.1.1", t0);
  check("the limiting failure reports it locked the account", locked === true);
  check("locked for that email + address", isLoginLocked("a@x.com", "1.1.1.1", t0));
  check("email match is case-insensitive", isLoginLocked("A@X.com", "1.1.1.1", t0));
  check("same person from another address is NOT locked by the typo budget", !isLoginLocked("a@x.com", "2.2.2.2", t0));
  check("another email from that address is NOT locked", !isLoginLocked("b@x.com", "1.1.1.1", t0));
  check("lock expires after the window", !isLoginLocked("a@x.com", "1.1.1.1", t0 + LOGIN_WINDOW_MS + 1));

  resetLoginThrottle();
  for (let i = 0; i < LOGIN_LIMITS.emailAndIp - 1; i++) recordLoginFailure("c@x.com", "3.3.3.3", t0);
  recordLoginSuccess("c@x.com", "3.3.3.3");
  for (let i = 0; i < LOGIN_LIMITS.emailAndIp - 1; i++) recordLoginFailure("c@x.com", "3.3.3.3", t0);
  check("a correct password resets the typo budget", !isLoginLocked("c@x.com", "3.3.3.3", t0));

  resetLoginThrottle();
  for (let i = 0; i < LOGIN_LIMITS.ip; i++) recordLoginFailure(`u${i}@x.com`, "4.4.4.4", t0);
  check("one address trying many accounts is locked out of all of them", isLoginLocked("fresh@x.com", "4.4.4.4", t0));

  resetLoginThrottle();
  for (let i = 0; i < LOGIN_LIMITS.email; i++) recordLoginFailure("v@x.com", `10.0.0.${i}`, t0);
  check("many addresses against one account lock that account", isLoginLocked("v@x.com", "9.9.9.9", t0));

  // ── role ──
  check("database role wins", (await currentRole("u", async () => "ADMIN")) === "ADMIN");
  check("demoted admin acts as USER", (await currentRole("u", async () => "USER")) === "USER");
  check("deleted user acts as USER", (await currentRole("u", async () => null)) === "USER");
  check("unknown role string acts as USER", (await currentRole("u", async () => "ROOT")) === "USER");
  check("database failure fails closed", (await currentRole("u", async () => { throw new Error("down"); })) === "USER");
  check("super admin passes through", (await currentRole("u", async () => "SUPER_ADMIN")) === "SUPER_ADMIN");

  // ── ip ──
  check("forwarded header (Headers)", clientIp(new Headers({ "x-forwarded-for": "5.5.5.5, 10.0.0.1" })) === "5.5.5.5");
  check("forwarded header (plain object)", clientIp({ "x-forwarded-for": "6.6.6.6" }) === "6.6.6.6");
  check("x-real-ip fallback", clientIp({ "x-real-ip": "7.7.7.7" }) === "7.7.7.7");
  check("no header is null", clientIp({}) === null && clientIp(undefined) === null);

  if (failures) { console.error(`\n${failures} check(s) failed`); process.exit(1); }
  console.log("\nall checks passed");
}
main();
