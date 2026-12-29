import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildPaidTelegramDaily } from "../src/lib/paidTelegramDaily";
import { renderCardPng } from "../src/lib/telegram/card";

const now = new Date("2026-12-29T10:15:00Z");
const at = (h: number) => new Date(now.getTime() + h * 3600_000);
const out = buildPaidTelegramDaily([
  { metal: "PLATINUM", match: "Secret vs Premium", pick: "Secret win", odds: 1.5, kickoff: at(5) },
  { metal: "BRONZE", match: "C vs D", pick: "Over 2.5", odds: 2.1, kickoff: at(4) },
  { metal: "GOLD", match: "A vs B", pick: "A win", odds: 1.72, kickoff: at(6) },
  { metal: "GOLD", match: "A vs B", pick: "A or Draw", odds: 1.2, kickoff: at(6) },
  { metal: "SILVER", match: "Past vs Gone", pick: "Past win", kickoff: at(-1) },
  { metal: "SILVER", match: "E vs F", pick: "E or Draw", kickoff: at(3) },
], "Tue 29 Dec", now);
assert.ok(out, "builds");
assert.equal(out.card.template, "paid");
assert.equal(out.card.picks.length, 3, "platinum+past+duplicate excluded");
assert.ok(out.card.picks[0].time.startsWith("GOLD"), "gold first");
assert.ok(!JSON.stringify(out).toLowerCase().includes("platinum"), "no platinum leak");
assert.ok(out.caption.includes("No pick is a guarantee"));
assert.ok(out.caption.startsWith("VIP picks for today"), "channel is VIP card");
assert.ok(out.caption.includes("Premium members: your exclusive picks are not posted here - log in"), "premium login directed");
assert.equal(buildPaidTelegramDaily([], "Tue 29 Dec", now), null, "zero = no post");
assert.equal(buildPaidTelegramDaily([{ metal: "PLATINUM", match: "X vs Y", pick: "X win", kickoff: at(2) }], "Tue 29 Dec", now), null, "platinum-only = no post");

const route = readFileSync("src/app/api/telegram/commands/route.ts", "utf8");
assert.ok(route.includes('"paid"') && route.includes("Platinum picks are Premium dashboard only"), "route guards");

void renderCardPng(out.card).then((png) => {
  assert.ok(png.length > 5000, "card renders");
  console.log("check-paid-telegram-daily PASS");
});
