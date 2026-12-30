import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FREE_TELEGRAM_MAX_SHOWS,
  FREE_TELEGRAM_REMINDER_MS,
  freeTelegramPromptKey,
  paidTelegramJoinedKey,
  paidTelegramTakeoverKey,
  parseFreeTelegramPromptState,
  recordFreeTelegramJoinClick,
  recordFreeTelegramLater,
  recordFreeTelegramShown,
  serializeFreeTelegramPromptState,
  shouldShowFreeTelegramPrompt,
  shouldShowPaidTelegramBanner,
} from "../src/lib/telegramPrompt";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 30, 12, 0, 0);
const fresh = parseFreeTelegramPromptState(null);
const base = { createdAt: now - 60_000, paid: false, upsellPending: false, state: fresh, now };

// Free sheet: new unpaid account, first dashboard.
assert.equal(shouldShowFreeTelegramPrompt(base), true, "new free account sees the sheet");
// Paid members never get the free prompt.
assert.equal(shouldShowFreeTelegramPrompt({ ...base, paid: true }), false, "paid never sees free sheet");
// Existing free base is never swept in on deploy.
assert.equal(shouldShowFreeTelegramPrompt({ ...base, createdAt: now - 30 * DAY }), false, "old account never swept in");
assert.equal(shouldShowFreeTelegramPrompt({ ...base, createdAt: now - 6 * DAY }), true, "inside first window");
// Never stacked over the unanswered post-signup plan modal.
assert.equal(shouldShowFreeTelegramPrompt({ ...base, upsellPending: true }), false, "defers to signup upsell");

// Later on first showing -> exactly one reminder, seven days on.
const shownOnce = recordFreeTelegramShown(fresh, now);
assert.equal(shownOnce.shows, 1);
const afterLater = recordFreeTelegramLater(shownOnce);
assert.equal(afterLater.done, false, "first Later schedules the reminder, does not end it");
const reminderFacts = { ...base, createdAt: now - 8 * DAY, state: afterLater };
assert.equal(shouldShowFreeTelegramPrompt({ ...reminderFacts, now: now + FREE_TELEGRAM_REMINDER_MS - 1 }), false, "no reminder before 7 days");
assert.equal(shouldShowFreeTelegramPrompt({ ...reminderFacts, now: now + FREE_TELEGRAM_REMINDER_MS }), true, "reminder at 7 days");

// Reminder shown -> that is the last showing, whatever they tap.
const shownTwice = recordFreeTelegramShown(afterLater, now + FREE_TELEGRAM_REMINDER_MS);
assert.equal(shownTwice.shows, FREE_TELEGRAM_MAX_SHOWS);
assert.equal(shownTwice.done, true, "second showing ends the prompt");
assert.equal(shouldShowFreeTelegramPrompt({ ...reminderFacts, state: shownTwice, now: now + 30 * DAY }), false, "never a third showing");
assert.equal(recordFreeTelegramLater(shownTwice).done, true, "Later on reminder ends it");

// Join click ends it at once (click tracked, join never claimed).
const afterJoin = recordFreeTelegramJoinClick(shownOnce);
assert.equal(afterJoin.done, true);
assert.equal(shouldShowFreeTelegramPrompt({ ...base, state: afterJoin, now: now + 30 * DAY }), false, "no prompt after Join click");

// State round-trips; corrupt storage reads as fresh, never throws.
assert.deepEqual(parseFreeTelegramPromptState(serializeFreeTelegramPromptState(shownOnce)), shownOnce);
assert.deepEqual(parseFreeTelegramPromptState("{nope"), fresh);
assert.deepEqual(parseFreeTelegramPromptState('{"shows":"x"}'), fresh);
assert.equal(parseFreeTelegramPromptState('{"shows":99,"lastShownAt":1,"done":false}').done, true, "over-max shows reads as done");

// Keys are per user (shared browser), takeover per payment reference.
assert.notEqual(freeTelegramPromptKey("u1"), freeTelegramPromptKey("u2"));
assert.notEqual(paidTelegramJoinedKey("u1"), paidTelegramJoinedKey("u2"));
assert.notEqual(paidTelegramTakeoverKey("u1", "ref-a"), paidTelegramTakeoverKey("u1", "ref-b"), "renewal can show takeover again");
assert.equal(paidTelegramTakeoverKey("u1", null), paidTelegramTakeoverKey("u1", "  "), "no reference falls back to user");

// Paid banner: active paid + invite + not yet confirmed joined.
assert.equal(shouldShowPaidTelegramBanner({ paid: true, invitePresent: true, joinedConfirmed: false }), true);
assert.equal(shouldShowPaidTelegramBanner({ paid: true, invitePresent: true, joinedConfirmed: true }), false, "clears once joined confirmed");
assert.equal(shouldShowPaidTelegramBanner({ paid: false, invitePresent: true, joinedConfirmed: false }), false, "never for free");
assert.equal(shouldShowPaidTelegramBanner({ paid: true, invitePresent: false, joinedConfirmed: false }), false, "no invite configured, no banner");

// Wiring guards: invite only behind server paid gates, no auto-redirect,
// copy carries the 9am / caption / Premium-dashboard promises.
const dash = readFileSync("src/app/dashboard/page.tsx", "utf8");
assert.ok(dash.includes("paymentApplied && hasActivePaidAccess(sub) ? paidTelegramInviteUrl() : null"), "takeover invite gated on verified payment");
assert.ok(dash.includes("const paidInvite = paidTier ? paidTelegramInviteUrl() : null"), "banner invite gated on active paid tier");
assert.ok(dash.includes("!hasActivePaidAccess(sub)"), "free sheet server-gated to unpaid");
const prompt = readFileSync("src/components/TelegramPrompt.tsx", "utf8");
assert.ok(!prompt.includes("window.location"), "never auto-redirects");
assert.ok(prompt.includes('target="_blank"'), "Join opens Telegram in a new tab");
assert.ok(prompt.includes("TELEGRAM_CHANNEL_HANDLE"), "free handle from the one constant");
assert.ok(prompt.includes("before 12:30 WAT") || prompt.includes("12:30 WAT"), "free timing copy");
assert.ok(prompt.includes("by 9am WAT"), "paid 9am copy");
assert.ok(prompt.includes("VIP booking codes in the"), "VIP codes in caption copy");
assert.ok(prompt.includes("Your Premium exclusive picks stay here on your dashboard"), "Premium exclusives stay on dashboard");
assert.ok(prompt.includes("telegram_join_click"), "join click tracked");
assert.ok(!/\bAI\b/.test(prompt), "no AI wording");
const confirmation = readFileSync("src/components/PaymentConfirmation.tsx", "utf8");
assert.ok(confirmation.includes("PaidTelegramTakeover"), "full-screen prompt on payment success");
assert.ok(confirmation.indexOf("<PaidTelegramTakeover") > confirmation.indexOf("if (activated)"), "takeover only inside activated branch");

console.log("check-telegram-prompt PASS");
