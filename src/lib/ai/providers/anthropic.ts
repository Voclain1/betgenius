import { experimentScope } from "@/lib/vipQuotaExperiment";
/**
 * Anthropic provider — Claude Haiku 5.5, the primary (see PROVIDER_CHAIN in
 * src/lib/ai/analysis.ts for why, and at what effort). The model comparison
 * (scripts/compare-models.ts) goes through the same provider.
 *
 * Plain prompt-for-JSON, like the other providers: parsing and every check stay
 * in analysis.ts, so a comparison measures the models, not two pipelines.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { AIProvider, CompletionRequest, CompletionResult } from "@/lib/ai/providers/types";
import { completeThroughBatch } from "@/lib/ai/modelBatch";

export const DEFAULT_ANTHROPIC_MODEL = "claude-haiku-5-5";

export type AnthropicEffort = "low" | "medium" | "high";

/**
 * A provider at a given effort for the model's adaptive thinking. Haiku 5.5
 * defaults to medium; the comparison runs more than one setting side by side.
 * Without an explicit effort, ANTHROPIC_EFFORT applies, else the model default.
 */
export function makeAnthropicProvider(opts: { effort?: AnthropicEffort; maxRetries?: number } = {}): AIProvider {
  return {
    name: "anthropic",
    isConfigured: () => !!process.env.ANTHROPIC_API_KEY,
    complete: (req) => completeAnthropic(req, opts.effort ?? (process.env.ANTHROPIC_EFFORT as AnthropicEffort | undefined), opts.maxRetries ?? DEFAULT_MAX_RETRIES),
  };
}

/**
 * SDK retries per call in production. A research run that must cap HTTP
 * requests exactly (scripts/run-alt-market-experiment.ts) passes 0, so one
 * call is one request.
 */
export const DEFAULT_MAX_RETRIES = 1;

export const anthropicProvider: AIProvider = makeAnthropicProvider();

async function completeAnthropic(req: CompletionRequest, e: AnthropicEffort | undefined, maxRetries = DEFAULT_MAX_RETRIES): Promise<CompletionResult> {
  const model = process.env.ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL;
  // 90s per attempt: a high-effort call measured ~21s at p50, and the route's
  // maxDuration has to leave room for the fallback after a hung request.
  const experiment = experimentScope();
  if (experiment && model !== experiment.config.model) throw new Error("quota experiment: model changed");
  const client = new Anthropic({ timeout: 90_000, maxRetries: experiment ? 0 : maxRetries });

  // The system prompt (~5,800 tokens) is the same for every call of a kind, so
  // it is cached: a repeat within five minutes reads it at a tenth of the
  // price. The quota experiment keeps the plain request it was measured with.
  const params: Anthropic.Messages.MessageCreateParamsNonStreaming = {
    model,
    max_tokens: 16000,
    system: experiment ? req.system : [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: req.user }],
    ...(e ? { output_config: { effort: e } } : {}),
  };
  // Scheduled passes may answer through a half-price batch (src/lib/ai/modelBatch.ts);
  // everything else, and every experiment call, is instant.
  const { message: res, batched } = experiment
    ? { message: await client.messages.create(params), batched: false }
    : await completeThroughBatch(params, req.label, () => client.messages.create(params));

  if (experiment) await experiment.afterModel(`anthropic:${model}`, {
    promptTokens: res.usage.input_tokens ?? null,
    outputTokens: res.usage.output_tokens ?? null,
    totalTokens: null,
  });
  if (res.stop_reason === "refusal") {
    throw Object.assign(new Error(`anthropic refused (${res.stop_details?.category ?? "no category"})`), { name: "ModelRefusalError" });
  }
  if (res.stop_reason === "max_tokens") {
    throw Object.assign(new Error("anthropic output hit max_tokens"), { name: "NonJsonOutputError" });
  }

  const text = res.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  // promptTokens is the BILLED-EQUIVALENT input: cache writes cost 1.25x and
  // cache reads 0.1x of a normal input token, so the spend panel stays right.
  const cacheWrite = res.usage.cache_creation_input_tokens ?? 0;
  const cacheRead = res.usage.cache_read_input_tokens ?? 0;
  const promptTokens = res.usage.input_tokens == null ? null : res.usage.input_tokens + Math.round(cacheWrite * 1.25 + cacheRead * 0.1);
  return {
    text,
    usage: {
      promptTokens,
      // Thinking is billed as output and already included in output_tokens.
      outputTokens: res.usage.output_tokens ?? null,
      totalTokens: (promptTokens ?? 0) + (res.usage.output_tokens ?? 0) || null,
    },
    // ":batch" marks an answer billed at the batch rate (half price; see stats.ts).
    model: `anthropic:${model}${batched ? ":batch" : ""}`,
  };
}
