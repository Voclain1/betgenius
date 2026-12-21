/**
 * Admin provider test: one tiny real completion per provider, on demand.
 *
 * Why this exists: the fallback chain (Claude -> Gemini -> OpenAI -> Groq)
 * means a provider deep in the chain may never be called for weeks, so
 * "is the OpenAI key actually working?" had no answer short of an outage.
 * This makes exactly one minimal call to the named provider only — no
 * fallback, no prediction, no AIJob row — and reports what came back.
 *
 * Safety: admin route only (see src/app/api/admin/provider-test/route.ts),
 * a per-provider cooldown so the button cannot be hammered into a bill,
 * and errors are sanitized before they leave the server: key-shaped
 * strings and Authorization material are stripped, length capped.
 * Configured-ness is a boolean; key values are never read out or shown.
 */
import { makeAnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from "@/lib/ai/providers/anthropic";
import { geminiProvider, DEFAULT_GEMINI_MODEL } from "@/lib/ai/providers/gemini";
import { openaiProvider, DEFAULT_OPENAI_MODEL } from "@/lib/ai/providers/openai";
import { groqProvider, DEFAULT_GROQ_MODEL } from "@/lib/ai/providers/groq";
import type { AIProvider } from "@/lib/ai/providers/types";

export type ProviderInfo = {
  /** Stable id, matches AIJob.model prefix. */
  name: string;
  /** Display label for admin. */
  label: string;
  /** 1-based position in the generation chain. */
  position: number;
  /** Model that would be called (env override or default). */
  model: string;
  /** Key present in server env. The value is never exposed. */
  configured: boolean;
};

type RegistryEntry = { label: string; model: () => string; provider: AIProvider };

/** Chain order mirrors PROVIDER_CHAIN in src/lib/ai/analysis.ts. */
const REGISTRY: RegistryEntry[] = [
  { label: "Anthropic (Claude)", model: () => process.env.ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL, provider: makeAnthropicProvider({ effort: "low", maxRetries: 0 }) },
  { label: "Gemini", model: () => process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, provider: geminiProvider },
  { label: "OpenAI", model: () => process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL, provider: openaiProvider },
  { label: "Groq", model: () => process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL, provider: groqProvider },
];

export function providerInfos(): ProviderInfo[] {
  return REGISTRY.map((e, i) => ({
    name: e.provider.name,
    label: e.label,
    position: i + 1,
    model: e.model(),
    configured: e.provider.isConfigured(),
  }));
}

export type ProviderTestResult = {
  provider: string;
  ok: boolean;
  /** Provider-qualified model that answered, when it did. */
  model: string | null;
  latencyMs: number | null;
  usage: { promptTokens: number | null; outputTokens: number | null; totalTokens: number | null } | null;
  /** Sanitized failure reason; null on success. */
  error: string | null;
  /** Seconds until this provider may be tested again. */
  cooldownSeconds: number;
};

/** One test per provider per cooldown window, process-local. */
export const PROVIDER_TEST_COOLDOWN_MS = 30_000;
const lastTestAt = new Map<string, number>();

/** Strip anything key-shaped from an error before it reaches the browser. Pure. */
export function sanitizeProviderError(raw: unknown): string {
  let msg = raw instanceof Error ? raw.message : String(raw ?? "Unknown error");
  msg = msg
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [redacted]")
    .replace(/\b(sk|gsk|AIza|xai)-[A-Za-z0-9._\-]{8,}/g, "[redacted]")
    .replace(/\b[A-Za-z0-9_\-]{32,}\b/g, (m) => (/^[a-z0-9_\-]+$/.test(m) && m.includes("-") ? m : "[redacted]"))
    .replace(/(api[_-]?key["'\s:=]+)[^\s"',}]+/gi, "$1[redacted]");
  return msg.slice(0, 300);
}

const PING = {
  system: "Reply with JSON only.",
  user: 'Reply with exactly this JSON and nothing else: {"ok":true}',
  label: "admin provider test",
};

/**
 * Test one provider. `deps` is for the offline check script only;
 * production callers pass just the name.
 */
export async function testProvider(
  name: string,
  deps: { registry?: RegistryEntry[]; now?: () => number; lastTestAt?: Map<string, number> } = {},
): Promise<ProviderTestResult | null> {
  const registry = deps.registry ?? REGISTRY;
  const entry = registry.find((e) => e.provider.name === name);
  if (!entry) return null;
  const now = deps.now ?? Date.now;
  const stamps = deps.lastTestAt ?? lastTestAt;
  const base = { provider: name, model: null, latencyMs: null, usage: null };

  if (!entry.provider.isConfigured()) {
    return { ...base, ok: false, error: "Not configured — no API key set on the server.", cooldownSeconds: 0 };
  }
  const last = stamps.get(name) ?? 0;
  const waitMs = PROVIDER_TEST_COOLDOWN_MS - (now() - last);
  if (last > 0 && waitMs > 0) {
    return { ...base, ok: false, error: `Tested recently — wait ${Math.ceil(waitMs / 1000)}s before testing again.`, cooldownSeconds: Math.ceil(waitMs / 1000) };
  }
  stamps.set(name, now());
  const started = now();
  try {
    const res = await entry.provider.complete(PING);
    return {
      provider: name,
      ok: true,
      model: res.model,
      latencyMs: Math.max(0, now() - started),
      usage: res.usage,
      error: null,
      cooldownSeconds: Math.ceil(PROVIDER_TEST_COOLDOWN_MS / 1000),
    };
  } catch (err) {
    return {
      ...base,
      ok: false,
      latencyMs: Math.max(0, now() - started),
      error: sanitizeProviderError(err),
      cooldownSeconds: Math.ceil(PROVIDER_TEST_COOLDOWN_MS / 1000),
    };
  }
}
