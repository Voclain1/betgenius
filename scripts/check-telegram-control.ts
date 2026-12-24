import assert from "node:assert/strict";
import { TelegramChannel } from "../src/lib/telegram/channel";
import { telegramControlAuth } from "../src/lib/telegram/control";
import { renderCardPng, renderCardSvg, renderLogoPng } from "../src/lib/telegram/card";
import { fetchPhotoUrl, isAllowedPhotoUrl, MAX_PHOTO_BYTES } from "../src/lib/telegram/photoUrl";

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

  // Photo cards: distinct templates, escaped text, protected send.
  const svg = renderCardSvg({ template: "genius", dateLabel: "Thu 17 Dec",
    picks: [{ time: "18:00", match: "A < B & C", pick: "Home win" }] });
  // Card text is drawn as vector paths (no font dependency in production),
  // so assert path output rather than raw text nodes.
  assert.equal(svg.includes("<path"), true);
  assert.equal(svg.includes("A < B"), false);
  const png = await renderCardPng({ template: "banker", dateLabel: "Thu 17 Dec",
    picks: [{ time: "20:00", match: "PSV vs Vitesse", pick: "Home win" }] });
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  // Weekend/longshot/midweek: day-grouped two-column club+pick cards.
  for (const template of ["weekend", "longshot", "midweek", "midweeklongshot"] as const) {
    const grouped = await renderCardPng({ template, dateLabel: "Fri 18 - Sun 20 Dec", picks: [
      { time: "Fri 18 Dec", match: "Bayern", pick: "win either half" },
      { time: "Sat 19 Dec", match: "PSG", pick: "win" },
      { time: "Sun 20 Dec", match: "Real Madrid", pick: "win" },
    ] });
    assert.equal(grouped.subarray(1, 4).toString(), "PNG");
  }
  for (const crestUrls of [undefined, ["https://media.api-sports.io/football/teams/512.png", "https://media.api-sports.io/football/teams/487.png"]] as const) {
    const betday = await renderCardPng({ template: "betday", dateLabel: "Fri 18 Dec", crestUrls: crestUrls as [string, string] | undefined,
      picks: [{ time: "18:30", match: "Frosinone vs Lazio", pick: "Lazio to win · 2.22" }] });
    assert.equal(betday.subarray(1, 4).toString(), "PNG");
  }
  let photoForm: FormData | null = null;
  const photoBot = new TelegramChannel({ token: "123456:abcdefghijklmnopqrstuvwxyz_ABC-123", channel: "-1001234567890",
    fetcher: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      photoForm = init?.body as FormData;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 72 } }), { status: 200 });
    }) as typeof fetch });
  const photo = await photoBot.sendPhoto(png, "Caption");
  assert.equal(photo.status, "ok");
  assert.equal(photoForm!.get("protect_content"), "true");
  assert.equal(photoForm!.get("chat_id"), "-1001234567890");
  await assert.rejects(() => photoBot.sendPhoto(png, "x".repeat(1025)));

  // photoUrl: allowlisted hosts only, image content, 5MB cap.
  assert.equal(isAllowedPhotoUrl("https://files.muse.ai/poster.webp"), true);
  assert.equal(isAllowedPhotoUrl("https://media.api-sports.io/football/teams/487.png"), true);
  assert.equal(isAllowedPhotoUrl("https://evil.example/poster.png"), false);
  assert.equal(isAllowedPhotoUrl("http://files.muse.ai/poster.webp"), false);
  const imgFetcher = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/webp" } })) as typeof fetch;
  assert.equal((await fetchPhotoUrl("https://files.muse.ai/poster.webp", imgFetcher)).length, 3);
  await assert.rejects(() => fetchPhotoUrl("https://evil.example/x.png", imgFetcher));
  const bigFetcher = (async () => new Response(new Uint8Array(MAX_PHOTO_BYTES + 1), { status: 200, headers: { "content-type": "image/png" } })) as typeof fetch;
  await assert.rejects(() => fetchPhotoUrl("https://files.muse.ai/big.png", bigFetcher));

  const logo = await renderLogoPng();
  assert.equal(logo.subarray(1, 4).toString(), "PNG");
  assert.throws(() => bot.setTitle(""));
  assert.throws(() => bot.setDescription("x".repeat(256)));

  console.log("PASS Telegram transport and control-auth checks");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
