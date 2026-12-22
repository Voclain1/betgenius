/** Offline source pins for paid dashboard + daily email sections. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const dash = readFileSync("src/app/dashboard/page.tsx", "utf8");
const producers = readFileSync("src/lib/mail/producers.ts", "utf8");
let n = 0; const ok = (c: boolean, m: string) => { assert.ok(c, m); n++; };
ok(dash.includes("PaidPicksFirst"), "paid picks first section exists");
ok(dash.includes('hasActivePaidAccess(sub)'), "paid gate uses active access resolver");
ok(dash.includes('paidTier === "PREMIUM" ? await fetchTier("PREMIUM") : []'), "VIP never fetches Premium rows");
ok(dash.includes("72 * 3_600_000"), "72h horizon");
ok(!dash.includes("PAID_REVIEW"), "near-miss never referenced on dashboard");
ok(dash.includes("/predictions/weekend") && dash.includes("/predictions/bet-of-the-day") && dash.includes("/track-record"), "nav cards present");
ok(dash.includes("VIP and Premium picks are locked"), "free upgrade CTA");
ok(producers.includes("seenFixtures"), "email dedupes by fixture across tiers");
ok(producers.includes('daily-picks:${s.userId}:${date}'), "email idempotency key preserved");
console.log(`check-paid-dashboard: ${n} passed`);
