/**
 * OpenAI provider — an additional fallback behind Claude and Gemini.
 *
 * Plain fetch against OpenAI's chat-completions endpoint, same shape as the
 * Groq provider. Reached only when Claude and Gemini are unavailable, out of
 * quota/credit, or return unusable output (see the chain in
 * src/lib/ai/analysis.ts). Deliberately NOT load-balanced: the published
 * track record should measure one primary model, not an average.
 *
 * Default model GPT-6 Luna ($0.10 in / $0.50 out per 1M, checked Dec 19,
 * 2026) — the cheapest current OpenAI tier, priced identically to Claude
 * Haiku 5.5 list. Override with OPENAI_MODEL; keep MODEL_PRICES in
 * src/lib/generation/stats.ts in step. Picks it answers are flagged backup
 * in admin (src/lib/ai/backupModel.ts) until measured on settled fixtures.
 */
import type { AIProvider, CompletionRequest, CompletionResult } from "@/lib/ai/providers/types";

const ENDPOINT = "https://api.openai.com/v1/chat/completions";
export const DEFAULT_OPENAI_MODEL = "gpt-6-luna";
const TIMEOUT_MS = 60_000;

type OpenAIResponse = {
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  error?: { message?: string; type?: string };
};

export const openaiProvider: AIProvider = {
  name: "openai",
  isConfigured: () => !!process.env.OPENAI_API_KEY,
  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY is not set");
    const model = process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;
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
      throw new Error(`OpenAI ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as OpenAIResponse;
    if (json.error) throw new Error(`OpenAI error: ${json.error.message ?? json.error.type ?? "unknown"}`);
    const text = json.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) throw new Error("OpenAI returned an empty completion");
    return {
      text: text.trim(),
      usage: {
        promptTokens: json.usage?.prompt_tokens ?? null,
        outputTokens: json.usage?.completion_tokens ?? null,
        totalTokens: json.usage?.total_tokens ?? null,
      },
      model: `openai:${model}`,
    };
  },
};
