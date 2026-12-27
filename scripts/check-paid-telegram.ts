import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPaidTelegramInviteUrl, paidTelegramInviteUrl } from "../src/lib/paidTelegram";
import { dailyPicksEmail, receiptEmail } from "../src/lib/mail/templates";

const invite = "https://t.me/+abcdefgh1234";
assert.equal(isPaidTelegramInviteUrl(invite), true);
assert.equal(isPaidTelegramInviteUrl("https://t.me/betgenius_ng"), false, "public channel is not an invite");
assert.equal(isPaidTelegramInviteUrl("https://evil.example/+abcdefgh1234"), false);
assert.equal(isPaidTelegramInviteUrl("http://t.me/+abcdefgh1234"), false);
assert.equal(paidTelegramInviteUrl({}), null);
assert.equal(paidTelegramInviteUrl({ PAID_TELEGRAM_INVITE_URL: invite }), invite);
assert.equal(paidTelegramInviteUrl({ PAID_TELEGRAM_INVITE_URL: "nope" }), null);

const receipt = receiptEmail({ tier: "VIP", amountNgn: 14900, reference: "r1", paidAt: new Date(), accessUntil: null, paidTelegramInviteUrl: invite });
assert.ok(receipt.html.includes(invite) && receipt.text.includes(invite), "receipt carries invite");
const receiptNo = receiptEmail({ tier: "VIP", amountNgn: 14900, reference: "r1", paidAt: new Date(), accessUntil: null });
assert.ok(!receiptNo.html.includes("t.me/+"), "receipt without invite stays clean");

const daily = dailyPicksEmail({ tier: "PREMIUM", dateLabel: "Today", picks: [{ home: "A", away: "B", league: null, kickoff: new Date(), market: "Winner", pick: "A", odds: 1.5, href: "https://www.betgenius.ng/x" }], unsubscribeUrl: null, feedHref: "https://www.betgenius.ng/predictions/premium", paidTelegramInviteUrl: invite });
assert.ok(daily.html.includes(invite) && daily.text.includes(invite), "daily carries invite");

// Gating guards: invite only behind active-paid surfaces, never public.
const dash = readFileSync("src/app/dashboard/page.tsx", "utf8");
assert.ok(dash.includes("paymentApplied && hasActivePaidAccess(sub) ? paidTelegramInviteUrl() : null"), "payment success gated");
const producers = readFileSync("src/lib/mail/producers.ts", "utf8");
assert.ok((producers.match(/paidTelegramInviteUrl: paidTelegramInviteUrl\(\)/g) ?? []).length === 2, "receipt+daily producers only");
for (const pub of ["src/components/PromoBanners.tsx", "src/components/SiteFooter.tsx", "src/components/Nav.tsx"]) {
  assert.ok(!readFileSync(pub, "utf8").includes("paidTelegram"), `${pub} must not expose paid invite`);
}
console.log("check-paid-telegram PASS");
