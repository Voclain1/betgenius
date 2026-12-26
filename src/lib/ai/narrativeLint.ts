/**
 * Narrative reasoning lint (owner direction, 26 Dec 2026).
 *
 * The complaint: previews read as a surface stat dump — table, form, goals
 * for/against and top scorers listed in order, with no meaning attached.
 * The standard now: fact -> what it means -> risk/counterpoint -> clear
 * verdict tied to the pick, in simple human words, only from supplied data.
 *
 * COST RULE: this is local and deterministic. No extra model call, and a
 * lint finding NEVER rejects a draft or triggers a retry — the call is
 * already paid for. Stat-dump / forced-phrase sentences are removed only
 * when enough honest prose remains; everything else is a warning for the
 * log. The prompt side (houseVoice.editorialStandardsBlock) carries the
 * standard itself and is shorter than the block it replaced.
 */
import { removeSentences } from "@/lib/ai/staffClaims";

/** Stock phrases that mark templated copy. Kept narrow: ordinary football
 *  usage of the same words ("a lively contest" is the target, "lively"
 *  alone is not). */
export const FORCED_PHRASES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bon paper\b/i, label: "on paper" },
  { pattern: /\bthis fixture pits\b/i, label: "this fixture pits" },
  { pattern: /\barrive as the (?:stronger|better) side\b/i, label: "arrive as the stronger side" },
  { pattern: /\bthose (?:attacking |defensive )?records point to\b/i, label: "those records point to" },
  { pattern: /\bpoint(?:s|ing)? to a lively\b/i, label: "points to a lively" },
  { pattern: /\blively contest\b/i, label: "lively contest" },
  { pattern: /\bwelcome (?:a|an|the) [^.]{0,60} side\b/i, label: "welcome a ... side" },
  { pattern: /\bwill be looking to\b/i, label: "will be looking to" },
  { pattern: /\bgo into (?:this|the) (?:game|match|fixture) (?:in|on)\b/i, label: "go into this game" },
  { pattern: /\bset to be an? (?:entertaining|intriguing|fascinating)\b/i, label: "set to be entertaining" },
];

const SENTENCES = /(?<=[.!?])\s+|\n+/;
export const splitSentences = (text: string) => text.split(SENTENCES).map((s) => s.trim()).filter(Boolean);
export const wordCount = (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0);
/** Numeric tokens: digits, scores and lines. Word-numbers ("seven") are
 *  prose, not a dump, and are not counted. */
export const numericTokens = (text: string) => text.match(/\d+(?:\.\d+)?(?:[-–]\d+)?/g) ?? [];
/** Digits plus word-numbers: "second on 31, seventh on 25" is a dump too. */
export const numberDensity = (text: string) =>
  numericTokens(text).length + (text.match(/\b(?:one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/gi)?.length ?? 0);

export type NarrativeIssue = { code: string; field: string; detail: string };

export const PREVIEW_WORDS = { min: 80, max: 180 } as const;
export const REASONING_WORDS = { min: 35, max: 105 } as const;
const MAX_SENTENCE_WORDS = 34;
const MAX_NUMBERS_PER_SENTENCE = 3;

const RISK_MARKER = /\b(risk|but|though|although|however|problem|danger|concern|against that|the catch|downside|worry)\b/i;

/** Words a verdict sentence for this pick should contain, in plain form. */
export function verdictKeywords(marketType: string, selection: unknown, home: string, away: string): string[] {
  const value = (selection as { value?: string } | null)?.value ?? "";
  const line = (selection as { line?: number } | null)?.line;
  const direction = (selection as { direction?: string } | null)?.direction ?? "";
  switch (marketType) {
    case "BTTS": return value === "NO" ? ["clean sheet", "fail to score", "not both"] : ["both teams to score", "both score", "both to score", "score at both ends"];
    case "OVER_UNDER": return [`${direction.toLowerCase()} ${line}`, direction.toLowerCase() === "over" ? "goals" : "low-scoring"];
    case "MATCH_WINNER": return [value === "AWAY" ? away : home, "win"];
    case "DOUBLE_CHANCE": return ["or draw", "avoid defeat", "unbeaten", home, away];
    case "DRAW_NO_BET": return ["draw no bet", "win", value === "AWAY" ? away : home];
    case "TEAM_TOTAL": return ["goals", home, away];
    default: return [home, away, "win", "goals", "draw"];
  }
}

/**
 * Deterministic checks. `evidenceText` is the supplied digest as text; a
 * number that appears nowhere in it (and is not a market line or a small
 * count) is flagged ungrounded. Small counts (<=10) and lines (x.5) are
 * exempt: "two of eight at home" derives from supplied records and a line
 * is the pick itself, not a fact claim.
 */
export function narrativeIssues(input: {
  matchPreview?: string | null;
  reasoning?: string | null;
  evidenceText?: string;
  verdictWords?: string[];
}): NarrativeIssue[] {
  const issues: NarrativeIssue[] = [];
  const fields: Array<[string, string | null | undefined, { min: number; max: number }]> = [
    ["matchPreview", input.matchPreview, PREVIEW_WORDS],
    ["reasoning", input.reasoning, REASONING_WORDS],
  ];
  for (const [field, text, bounds] of fields) {
    if (!text?.trim()) continue;
    const words = wordCount(text);
    if (words > bounds.max) issues.push({ code: "too-long", field, detail: `${words} words (max ${bounds.max})` });
    for (const sentence of splitSentences(text)) {
      if (wordCount(sentence) > MAX_SENTENCE_WORDS)
        issues.push({ code: "sentence-too-long", field, detail: sentence.slice(0, 90) });
      if (numberDensity(sentence) > MAX_NUMBERS_PER_SENTENCE + 1)
        issues.push({ code: "stat-dump", field, detail: sentence.slice(0, 90) });
      for (const phrase of FORCED_PHRASES)
        if (phrase.pattern.test(sentence)) issues.push({ code: "forced-phrase", field, detail: phrase.label });
    }
    if (input.evidenceText) {
      for (const token of numericTokens(text)) {
        const n = Number(token.split(/[-–]/)[0]);
        if (n <= 10 || /\.5$/.test(token)) continue;
        if (!input.evidenceText.includes(token))
          issues.push({ code: "ungrounded-number", field, detail: token });
      }
    }
  }
  const reasoning = input.reasoning?.trim();
  if (reasoning) {
    if (!RISK_MARKER.test(reasoning))
      issues.push({ code: "risk-missing", field: "reasoning", detail: "no counterpoint named" });
    const sentences = splitSentences(reasoning);
    const last = (sentences[sentences.length - 1] ?? "").toLowerCase();
    const words = (input.verdictWords ?? []).map((w) => w.toLowerCase()).filter(Boolean);
    if (words.length && !words.some((w) => last.includes(w)))
      issues.push({ code: "verdict-missing", field: "reasoning", detail: "last sentence does not name the pick" });
  }
  return issues;
}

/**
 * Remove stat-dump and forced-phrase sentences when enough prose remains
 * (preview >= 80 words, reasoning >= 35). Never empties a field, never
 * rejects: a thin-but-honest draft beats a paid retry.
 */
export function applyNarrativeLint<T extends { matchPreview?: string; predictions?: Array<{ reasoning?: string }> }>(
  output: T,
): { output: T; removed: string[] } {
  const removed: string[] = [];
  const clean = (text: string | undefined, floor: number): string | undefined => {
    if (!text?.trim()) return text;
    const bad = splitSentences(text).filter(
      (s) => numberDensity(s) > MAX_NUMBERS_PER_SENTENCE + 1 || FORCED_PHRASES.some((p) => p.pattern.test(s)),
    );
    if (!bad.length) return text;
    const kept = removeSentences(text, new Set(bad));
    if (wordCount(kept) < floor) return text;
    removed.push(...bad);
    return kept;
  };
  return {
    output: {
      ...output,
      ...(output.matchPreview !== undefined ? { matchPreview: clean(output.matchPreview, PREVIEW_WORDS.min) } : {}),
      ...(output.predictions
        ? { predictions: output.predictions.map((p) => ({ ...p, reasoning: clean(p.reasoning, REASONING_WORDS.min) })) }
        : {}),
    } as T,
    removed,
  };
}
