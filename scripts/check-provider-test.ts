/**
 * Offline checks for the admin provider test (src/lib/ai/providerTest.ts).
 * No network, no keys: fake providers exercise success, failure,
 * unconfigured, unknown and cooldown paths; error sanitization is pinned
 * so a key-shaped string can never reach the browser. Route auth gating
 * is asserted from source (admin session + isAdmin before any test call).
 *
 * Run: npx tsx scripts/check-provider-test.ts
 */
import { readFileSync } from "node:fs";
import { providerInfos, sanitizeProviderError, testProvider } from "../src/lib/ai/providerTest";
import type { AIProvider } from "../src/lib/ai/providers/types";

let passed = 0;
const failures: string[] = [];
const check = (label: string, cond: boolean, got?: unknown) => {
  if (cond) passed++;
  else failures.push(`${label}${got === undefined ? "" : `\n      got: ${JSON.stringify(got)}`}`);
};

const fake = (name: string, configured: boolean, impl: AIProvider["complete"]): AIProvider => ({
  name,
  isConfigured: () => configured,
  complete: impl,
});
const entry = (provider: AIProvider) => ({ label: provider.name, model: () => "fake-model", provider });

async function main() {
  // Registry shape: chain order, configured is boolean, no key material.
  const infos = providerInfos();
  check("four providers in chain order", infos.map((p) => p.name).join(",") === "anthropic,gemini,openai,groq", infos);
  check("positions 1-4", infos.every((p, i) => p.position === i + 1));
  check("configured booleans", infos.every((p) => typeof p.configured === "boolean"));
  check("models named", infos.every((p) => p.model.length > 0));

  // Success: model, latency, usage pass through; ping is tiny JSON.
  let seenUser = "";
  const ok = fake("openai", true, async (req) => {
    seenUser = req.user;
    return { text: '{"ok":true}', usage: { promptTokens: 12, outputTokens: 5, totalTokens: 17 }, model: "openai:gpt-6-luna" };
  });
  const stamps = new Map<string, number>();
  let clock = 1_000_000;
  const deps = { registry: [entry(ok)], now: () => (clock += 250), lastTestAt: stamps };
  const r1 = await testProvider("openai", deps);
  check("success ok", r1?.ok === true, r1);
  check("success model", r1?.model === "openai:gpt-6-luna");
  check("success usage", r1?.usage?.totalTokens === 17);
  check("ping asks tiny JSON", seenUser.includes('{"ok":true}') && seenUser.length < 120, seenUser);

  // Cooldown: immediate second test refused without calling provider.
  let calls = 0;
  const counting = fake("openai", true, async () => {
    calls++;
    return { text: "{}", usage: { promptTokens: null, outputTokens: null, totalTokens: null }, model: "openai:x" };
  });
  const stamps2 = new Map<string, number>([["openai", 5_000]]);
  const r2 = await testProvider("openai", { registry: [entry(counting)], now: () => 6_000, lastTestAt: stamps2 });
  check("cooldown refuses", r2?.ok === false && calls === 0 && (r2?.cooldownSeconds ?? 0) > 0, r2);

  // Unconfigured: no call, clear reason.
  const r3 = await testProvider("groq", { registry: [entry(fake("groq", false, counting.complete))], lastTestAt: new Map() });
  check("unconfigured refused", r3?.ok === false && /Not configured/.test(r3?.error ?? ""), r3);

  // Unknown provider: null (route turns into 400).
  check("unknown provider null", (await testProvider("nope", { registry: [], lastTestAt: new Map() })) === null);

  // Failure: error sanitized, latency reported.
  const boom = fake("gemini", true, async () => {
    throw new Error("Gemini 401: api_key=AIzaSyFAKEKEYFAKEKEYFAKEKEY1234567890 Bearer sk-proj-FAKEFAKEFAKEFAKE");
  });
  const r4 = await testProvider("gemini", { registry: [entry(boom)], lastTestAt: new Map() });
  check("failure not ok", r4?.ok === false, r4);
  check("error has no key material", !/AIza|sk-proj|FAKEKEY/.test(r4?.error ?? ""), r4?.error);
  check("sanitize caps length", sanitizeProviderError(new Error("x".repeat(1000))).length <= 300);
  check("sanitize keeps model ids", sanitizeProviderError(new Error("model gpt-6-luna not found")).includes("gpt-6-luna"));

  // Route auth gating pinned from source.
  const route = readFileSync(new URL("../src/app/api/admin/provider-test/route.ts", import.meta.url), "utf8");
  check("route requires admin", route.includes("getServerSession") && route.includes("isAdmin(session?.user.role)") && route.includes("403"));
  check("route validates provider enum", route.includes('z.enum(["anthropic", "gemini", "openai", "groq"])'));
  check("auth before test call", route.indexOf("isAdmin") < route.indexOf("testProvider("));

  console.log(`check-provider-test: ${passed} passed, ${failures.length} failed`);
  for (const f of failures) console.log(`  FAIL ${f}`);
  if (failures.length) process.exit(1);
}

main();
