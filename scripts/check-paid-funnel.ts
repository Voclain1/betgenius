/**
 * Paid funnel + throughput (26 Dec 2026): plain-language funnel aggregation,
 * run limit 1->3 only when 3+ qualified, attempt window inside 12h to a 3h
 * lead with late-add flagging. Gate/metals unchanged.
 */
import { summarisePaidFunnel } from "@/lib/paidFunnel";
import {
  VIP_PREMIUM_RUN_LIMIT, VIP_PREMIUM_RUN_LIMIT_MAX, paidRunLimit,
  paidMinLeadHours, isLateAdd, inVipPremiumWindow,
} from "@/lib/vipPremiumOverlay";

let failures = 0;
const check = (label: string, ok: boolean) => { if (!ok) { failures++; console.error(`FAIL ${label}`); } };
const eq = (label: string, a: unknown, b: unknown) => check(`${label} (${String(a)} === ${String(b)})`, a === b);

// Run limit: thin queue keeps 1, rich queue gets 3, env rollback clamps.
eq("thin queue stays 1", paidRunLimit(2, {}), 1);
eq("rich queue gets 3", paidRunLimit(3, {}), 3);
eq("rich queue capped at 3", paidRunLimit(20, {}), VIP_PREMIUM_RUN_LIMIT_MAX);
eq("rollback PAID_RUN_LIMIT=1", paidRunLimit(20, { PAID_RUN_LIMIT: "1" }), 1);
eq("clamp above max", paidRunLimit(20, { PAID_RUN_LIMIT: "9" }), 3);
eq("base limit still 1", VIP_PREMIUM_RUN_LIMIT, 1);

// Lead window: default 3h, rollback 12h, clamped.
eq("default lead 3h", paidMinLeadHours({}), 3);
eq("rollback lead 12h", paidMinLeadHours({ PAID_MIN_LEAD_HOURS: "12" }), 12);
eq("clamp below 3", paidMinLeadHours({ PAID_MIN_LEAD_HOURS: "1" }), 3);
const now = new Date("2026-12-26T09:00:00Z");
check("4h to kickoff now inside window", inVipPremiumWindow(new Date(now.getTime() + 4 * 3_600_000), now, {}));
check("2h to kickoff still outside", !inVipPremiumWindow(new Date(now.getTime() + 2 * 3_600_000), now, {}));
check("4h outside under rollback", !inVipPremiumWindow(new Date(now.getTime() + 4 * 3_600_000), now, { PAID_MIN_LEAD_HOURS: "12" }));
check("late add inside 12h", isLateAdd(new Date(now.getTime() + 4 * 3_600_000), now));
check("not late at 13h", !isLateAdd(new Date(now.getTime() + 13 * 3_600_000), now));

// Funnel: latest snapshot, plain stop reasons, today totals deduped.
const run = (ranAt: string, vp: object, results: object[] = []) => ({ ranAt: new Date(ranAt), detail: { vipPremium: vp, results } });
const funnel = summarisePaidFunnel([
  run("2026-12-26T08:45:00Z", { considered: 90, inScope: 30, freshlyPriced: 18, qualified: 5, published: 2, skipped: { MARKET_BELOW_BAR: 10, NO_FRESH_QUOTE: 12, ONLY_TOO_SHORT: 3 } },
    [{ fixture: "A vs B", kickoff: "2026-12-26T15:00:00Z", ok: true }, { fixture: "C vs D", kickoff: "2026-12-27T15:00:00Z", ok: true }]),
  run("2026-12-26T08:30:00Z", { considered: 88, inScope: 29, freshlyPriced: 17, qualified: 4, published: 1, skipped: { NO_FRESH_QUOTE: 12 } },
    [{ fixture: "A vs B", kickoff: "2026-12-26T15:00:00Z", ok: true }]),
  run("2026-12-25T20:00:00Z", { considered: 80, published: 9 }, [{ fixture: "E vs F", kickoff: "2026-12-26T15:00:00Z", ok: true }]),
], new Date("2026-12-26T09:00:00Z"));
eq("snapshot lookedAt", funnel.lookedAt, 90);
eq("snapshot strongEnough", funnel.strongEnough, 5);
eq("top stop reason plain", funnel.stoppedBecause[0]?.label, "No fresh bookmaker price yet");
eq("tried today deduped", funnel.triedToday, 2);
eq("published today sums runs", funnel.publishedToday, 3);
eq("late adds today", funnel.lateAddsToday, 1);
eq("empty runs safe", summarisePaidFunnel([], now).lookedAt, 0);

if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("check-paid-funnel: all passed");
