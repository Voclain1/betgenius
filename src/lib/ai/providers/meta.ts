/**
 * Meta Model API provider — Muse Ember 1.1 by default (Voclain, Dec 18, 2026:
 * cost is the driver; the early lane generates 5 days ahead, so volume is
 * ~5x the daily card). Ember is $0.07/$0.35 per 1M tokens against Haiku's
 * $1/$5, with cached input at $0.002. META_MODEL can point at muse-spark-1.3
 * ($1.25/$4.25) without a code change.
 *
 * Plain fetch against the OpenAI-compatible chat-completions endpoint, like
 * the Groq provider. Quality is protected downstream, not here: the same
 * prompt construction, parsing, evidence-claim and prose gates in analysis.ts
 * run whoever answers, and meta picks stay flagged as backup-model in admin
 * review until the A/B on settled fixtures (scripts/compare-models.ts,
 * CLAUDE_ARMS=meta) says otherwise. Unconfigured (no MODEL_API_KEY) = skipped.
 */
import type { AIProvider, CompletionRequest, CompletionResult } from "@/lib/ai/providers/types";

const ENDPOINT = "https://api.meta.ai/v1/chat/completions";
export const DEFAULT_META_MODEL = "muse-ember-1.1";
const TIMEOUT_MS = 90_000;

type MetaResponse = {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message?: string; type?: string };
};

export const metaProvider: AIProvider = {
  name: "meta",
  isConfigured: () => !!process.env.MODEL_API_KEY,

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const apiKey = process.env.MODEL_API_KEY;
    if (!apiKey) throw new Error("MODEL_API_KEY is not set");
    const model = process.env.META_MODEL || DEFAULT_META_MODEL;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        signal: controller.signal,
        cache: "no-store",
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          response_format: { type: "json_object" },
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        }),
      });
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Meta ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as MetaResponse;
    if (json.error) throw new Error(`Meta error: ${json.error.message ?? json.error.type ?? "unknown"}`);
    const text = json.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) throw new Error("Meta returned an empty completion");

    return {
      text: text.trim(),
      usage: {
        promptTokens: json.usage?.prompt_tokens ?? null,
        outputTokens: json.usage?.completion_tokens ?? null,
        totalTokens: json.usage?.total_tokens ?? null,
      },
      model: `meta:${model}`,
    };
  },
};
