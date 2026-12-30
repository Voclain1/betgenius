import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assessPaidChannel, isPaidTelegramChannelId, isPaidTelegramInviteUrl,
  PAID_TELEGRAM_CHANNEL_DESCRIPTION, PAID_TELEGRAM_CHANNEL_NAME,
  paidTelegramChannelId, paidTelegramInviteUrl } from "../src/lib/paidTelegram";
import { TelegramChannel } from "../src/lib/telegram/channel";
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
assert.ok(daily.html.includes("log in to your dashboard every day"), "premium daily email directs login");
assert.ok(daily.html.includes("Gold, Silver and Bronze picks only"), "telegram is VIP card only");
assert.ok(readFileSync("src/components/TelegramPrompt.tsx", "utf8").includes("Your Premium exclusive picks stay here on your dashboard"), "dashboard premium copy");
assert.ok(dash.includes("const paidInvite = paidTier ? paidTelegramInviteUrl() : null"), "banner invite gated on active paid");
assert.ok(!PAID_TELEGRAM_CHANNEL_DESCRIPTION.includes("Platinum"), "channel description no platinum");
const producers = readFileSync("src/lib/mail/producers.ts", "utf8");
assert.ok((producers.match(/paidTelegramInviteUrl: paidTelegramInviteUrl\(\)/g) ?? []).length === 2, "receipt+daily producers only");
for (const pub of ["src/components/PromoBanners.tsx", "src/components/SiteFooter.tsx", "src/components/Nav.tsx"]) {
  assert.ok(!readFileSync(pub, "utf8").includes("paidTelegram"), `${pub} must not expose paid invite`);
}
// Paid channel target: numeric -100 id only, unset = off.
assert.equal(isPaidTelegramChannelId("-1001234567890"), true);
assert.equal(isPaidTelegramChannelId("@betgenius_ng"), false);
assert.equal(paidTelegramChannelId({}), null);
assert.equal(paidTelegramChannelId({ PAID_TELEGRAM_CHANNEL_ID: "-1001234567890" }), "-1001234567890");

// Branding/protection assessment from getChat shape.
const good = assessPaidChannel({ type: "channel", title: PAID_TELEGRAM_CHANNEL_NAME,
  description: PAID_TELEGRAM_CHANNEL_DESCRIPTION, has_protected_content: true, photo: { small_file_id: "x" } });
assert.equal(good.ok, true);
const bad = assessPaidChannel({ type: "channel", title: "x", has_protected_content: false });
assert.equal(bad.ok, false); assert.ok(bad.manual.some((m) => m.includes("Restrict saving content")));

// Paid sends carry protect_content; free sends do not.
async function sentPayload(protect: boolean) {
  let body = "";
  const ch = new TelegramChannel({ token: "123456:abcDEF_-xyz", channel: "-1001234567890",
    protectContent: protect,
    fetcher: (async (_u: string, init: { body: string }) => { body = init.body;
      return { ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) }; }) as never });
  await ch.sendText("hi"); return JSON.parse(body);
}
void sentPayload(true).then(async (paid) => {
  assert.equal(paid.protect_content, true);
  assert.equal((await sentPayload(false)).protect_content, undefined);
  console.log("check-paid-telegram protect PASS");
});

// Target routing guards in source.
const approve = readFileSync("src/app/api/telegram/commands/approve/route.ts", "utf8");
assert.ok(approve.includes("telegramTargetChannel(target)"), "approve uses previewed target");
const commands = readFileSync("src/app/api/telegram/commands/route.ts", "utf8");
assert.ok(commands.includes('z.enum(["free", "paid"])'), "named target only");
assert.ok(commands.includes("assessPaidChannel"), "paid-channel check endpoint");
const control = readFileSync("src/lib/telegram/control.ts", "utf8");
assert.ok(control.includes("channel === base.channel"), "paid must differ from free");
console.log("check-paid-telegram PASS");
