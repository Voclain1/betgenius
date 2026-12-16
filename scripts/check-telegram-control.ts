import assert from "node:assert/strict";
import { TelegramChannel } from "../src/lib/telegram/channel";
import { telegramControlAuth } from "../src/lib/telegram/control";

async function main() {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 71 } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const bot = new TelegramChannel({ token: "123456:abcdefghijklmnopqrstuvwxyz_ABC-123", channel: "-1001234567890", fetcher: fakeFetch });
  const sent = await bot.sendText("BetGenius test");
  assert.equal(sent.status, "ok");
  assert.equal(calls[0].body.chat_id, "-1001234567890");
  assert.equal(calls[0].body.text, "BetGenius test");
  assert.equal(calls[0].url.includes("123456:abcdefghijklmnopqrstuvwxyz_ABC-123"), true);

  await bot.editText(71, "Updated");
  await bot.pin(71);
  await bot.unpin(71);
  await bot.delete(71);
  assert.deepEqual(calls.slice(1).map((call) => Object.keys(call.body).sort()), [
    ["chat_id", "message_id", "text"],
    ["chat_id", "disable_notification", "message_id"].sort(),
    ["chat_id", "message_id"],
    ["chat_id", "message_id"],
  ]);

  assert.throws(() => new TelegramChannel({ token: "bad", channel: "-1001234567890" }));
  assert.throws(() => new TelegramChannel({ token: "123456:abcdefghijklmnopqrstuvwxyz_ABC-123", channel: "@publicchannel" }));
  assert.throws(() => bot.sendText(""));
  assert.throws(() => bot.sendText("x".repeat(4097)));
  assert.throws(() => bot.delete(0));

  const rejected = new TelegramChannel({
    token: "123456:abcdefghijklmnopqrstuvwxyz_ABC-123",
    channel: "-1001234567890",
    fetcher: (async () => new Response(JSON.stringify({ ok: false, error_code: 400 }), { status: 400 })) as typeof fetch,
  });
  assert.deepEqual(await rejected.sendText("No"), { status: "rejected", code: 400 });

  const uncertain = new TelegramChannel({
    token: "123456:abcdefghijklmnopqrstuvwxyz_ABC-123",
    channel: "-1001234567890",
    fetcher: (async () => { throw new Error("network failure"); }) as typeof fetch,
  });
  assert.deepEqual(await uncertain.sendText("Maybe sent"), { status: "uncertain" });

  const oldEnabled = process.env.TELEGRAM_CONTROL_ENABLED;
  const oldKey = process.env.TELEGRAM_CONTROL_API_KEY;
  process.env.TELEGRAM_CONTROL_ENABLED = "true";
  process.env.TELEGRAM_CONTROL_API_KEY = "a".repeat(64);
  assert.equal(telegramControlAuth(new Request("https://example.test", { headers: { authorization: "Bearer " + "a".repeat(64) } })), true);
  assert.equal(telegramControlAuth(new Request("https://example.test", { headers: { authorization: "Bearer " + "b".repeat(64) } })), false);
  process.env.TELEGRAM_CONTROL_ENABLED = "false";
  assert.equal(telegramControlAuth(new Request("https://example.test", { headers: { authorization: "Bearer " + "a".repeat(64) } })), false);
  if (oldEnabled === undefined) delete process.env.TELEGRAM_CONTROL_ENABLED; else process.env.TELEGRAM_CONTROL_ENABLED = oldEnabled;
  if (oldKey === undefined) delete process.env.TELEGRAM_CONTROL_API_KEY; else process.env.TELEGRAM_CONTROL_API_KEY = oldKey;

  console.log("PASS Telegram transport and control-auth checks");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
