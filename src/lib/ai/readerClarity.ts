/**
 * Reader clarity (editorial review, 1 Dec 2026).
 *
 * A read-only review of 255 published free picks found prose that was hard to
 * follow for reasons a prompt alone had not fixed. This module covers the
 * parts that can be checked deterministically, applied to every draft after
 * the evidence checks (checkPredictionOutput):
 *
 *   1. Player and manager initials ("L. Baines's side"): rewritten to the
 *      surname, only for a name the evidence itself spells that way, so
 *      club names such as "F.C. Copenhagen" are never touched.
 *   2. Caveats about the information ("should be treated as indicative
 *      only"): the sentence is removed. It tells the reader nothing about the
 *      football and makes the pick sound unsure of its own evidence.
 *   3. Commentary on a market that is not the pick ("this also tilts toward
 *      Under 2.5"): the sentence is removed from that pick's reasoning.
 *   4. A double-chance pick whose reasoning argues for a different pairing
 *      (pick "Eldense or Tenerife", text "Tenerife or a draw"): that pick is
 *      dropped, because the text and the bet disagree. If no pick is left the
 *      draft is rejected, as an evidence conflict is.
 *
 * Like stripUnsupportedClaims, it removes sentences rather than rejecting the
 * whole draft wherever the rest still stands: the model call is already paid.
 */
import { removeSentences } from "@/lib/ai/staffClaims";

const SENTENCES = /(?<=[.!?])\s+|\n+/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * "X. Surname" tokens in the evidence (player, coach and absence names). Each
 * initial is followed by a space, so club initials ("F.C. Copenhagen") never match.
 */
export function initialledNames(evidenceText: string): string[] {
  const found = new Set<string>();
  for (const m of evidenceText.matchAll(/(?<![\p{L}.])(\p{Lu}\.\s(?:\p{Lu}\.\s)?)(\p{Lu}[\p{L}'’-]+(?:\s\p{Lu}[\p{L}'’-]+)?)/gu)) found.add(m[0]);
  return [...found].sort((a, b) => b.length - a.length);
}

/** Initial-and-surname names from the evidence, rewritten to the surname. */
export function surnamesOnly(text: string, names: readonly string[], protectedNames: readonly string[] = []): string {
  let out = text;
  for (const name of names) {
    if (protectedNames.some((p) => p.includes(name))) continue;
    const surname = name.replace(/^(\p{Lu}\.\s)+/u, "");
    out = out.replace(new RegExp(`(?<![\\p{L}.])${esc(name)}(?![\\p{L}])`, "gu"), surname);
  }
  return out;
}

/**
 * Phrase-level fixes, applied before any sentence is removed, so a sentence
 * that carries a real fact keeps it: "nine of the ten meetings in the sample"
 * becomes "nine of the ten meetings"; ", so the sample is still small" is cut;
 * "Team news dated 28 November lists" becomes "The latest team news lists".
 */
const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;
const PHRASE_FIXES: Array<[RegExp, string]> = [
  [/,?\s+(?:so|and|but|though|although)\s+(?:the|that)\s+sample\s+(?:is|remains|looks)\s+(?:still\s+|very\s+|quite\s+)?(?:small|limited|thin|short)\b/gi, ""],
  [/\s+(?:in|from|within)\s+(?:the|this|that)\s+(?:sample|data(?:set)?)\b/gi, ""],
  [new RegExp(String.raw`\b(?:the\s+)?(team\s+news|injury\s+(?:list|report|news)|absence\s+list|report)\s+(?:dated|from|as\s+of)\s+(?:\d{1,2}\s+${MONTH}|${MONTH}\s+\d{1,2})\b`, "gi"), "The latest $1" as string],
  [new RegExp(String.raw`(?<!\b(?:is|was|are|were))(?<!\b(?:is|was|are|were),?),?\s+(?:as\s+of|dated)\s+(?:\d{1,2}\s+${MONTH}|${MONTH}\s+\d{1,2})\b`, "gi"), ""],
];
export function fixPhrases(text: string): string {
  let out = text;
  for (const [re, by] of PHRASE_FIXES) out = out.replace(re, (...m) => by.replace("$1", String(m[1] ?? "").toLowerCase()));
  return out.replace(/^the latest/gm, "The latest").replace(/([.!?]\s+)the latest/g, "$1The latest").replace(/\s+,/g, ",").replace(/ {2,}/g, " ");
}

/** Sentences that comment on the information rather than the football. */
export const DATA_CAVEAT = new RegExp([
  String.raw`\b(?:should|must|can only)\s+be\s+(?:treated|read|taken|viewed|seen)\s+(?:as\s+)?(?:indicative|with\s+(?:some\s+)?caution|cautiously|carefully|as\s+a\s+guide)`,
  String.raw`\bindicative\s+only\b`,
  String.raw`\b(?:small|limited|thin|tiny)\s+(?:sample|sample\s+size|data\s*set|amount\s+of\s+data)\b`,
  String.raw`\bsample\s+(?:is|remains)\s+(?:still\s+|very\s+)?(?:small|limited|thin)\b`,
  String.raw`\b(?:the\s+)?(?:data|figures|numbers|statistics|stats|information)\s+(?:is|are|remains?)\s+(?:limited|thin|incomplete|patchy|sparse)\b`,
  String.raw`\b(?:figures|numbers|statistics|stats)\s+(?:may|might)\s+not\s+(?:fully\s+)?reflect\b`,
  String.raw`\bwith\s+(?:that|this)\s+caveat\b`,
  String.raw`\bsample\s+(?:for|of|on)\s+[^.!?]{1,40}?\s+(?:is|remains|looks)\s+(?:small|limited|thin|short)\b`,
  String.raw`\b(?:not\s+yet|never)\s+(?:been\s+)?(?:recorded|reported|logged|available)\b`,
  String.raw`\bthe\s+(?:one|game|match|result)s?\s+(?:not|yet\s+to\s+be)\s+(?:yet\s+)?recorded\b`,
  String.raw`\b(?:in|from|within)\s+the\s+(?:data|figures\s+we\s+have)\b`,
  String.raw`\bthe\s+data\s+(?:does|did)\s+not\b`,
  String.raw`\b(?:report|news|update|list)\s+(?:is|was)\s+dated\b`,
].join("|"), "i");

/**
 * A sentence in one pick's reasoning that pitches a DIFFERENT market:
 * "supports the under", "tilted toward Under 2.5", "both teams to score also
 * looks likely". Plain evidence ("they have kept five clean sheets",
 * "four of their last five went over 2.5 goals") is not matched.
 */
const GOALS_PITCH = /\b(?:tilt|lean|point)(?:s|ed|ing)?\s+(?:towards?|to)\s+(?:an?\s+|the\s+)?(?:under|over)\b(?!\s+(?:the\s+)?(?:last|course|past|previous|recent|their|its|his)\b)|\b(?:supports?|favou?rs?|backs?|suits?)\s+(?:an?|the)\s+(?:under|over)\b(?!\s+(?:the\s+)?(?:last|course|past|previous|recent|their|its|his)\b)|\bthe\s+(?:under|over)(?:\s+\d\.5)?(?:\s+goals)?\s+(?:call|pick|angle|play|bet)\b|\b(?:under|over)\s+\d\.5(?:\s+goals)?\s+(?:also\s+)?(?:looks|appeals)\b/i;
const BTTS_PITCH = /\bboth\s+teams\s+to\s+score\s+(?:also\s+)?(?:looks|appeals|is\s+(?:also\s+)?(?:likely|worth|a\s+strong))|\b(?:supports?|favou?rs?|points?\s+to(?:wards)?)\s+(?:both\s+teams\s+(?:to\s+)?scor|btts)/i;

export function offPickSentences(reasoning: string, marketType: string): string[] {
  const goals = marketType === "OVER_UNDER" || marketType === "TEAM_TOTAL";
  return reasoning.split(SENTENCES).filter((s) => (!goals && GOALS_PITCH.test(s)) || (marketType !== "BTTS" && BTTS_PITCH.test(s)));
}

/** The double-chance pairings, as a reader would write them. */
function pairingPatterns(home: string, away: string): Record<string, RegExp> {
  const h = esc(home), a = esc(away), draw = String.raw`(?:a|the)\s+draw`;
  return {
    HOME_OR_DRAW: new RegExp(String.raw`\b${h}\s+or\s+${draw}\b|\b${draw}\s+or\s+(?:an?\s+)?${h}\b`, "i"),
    AWAY_OR_DRAW: new RegExp(String.raw`\b${a}\s+or\s+${draw}\b|\b${draw}\s+or\s+(?:an?\s+)?${a}\b`, "i"),
    HOME_OR_AWAY: new RegExp(String.raw`\b${h}\s+or\s+${a}\b|\b${a}\s+or\s+${h}\b|\beither\s+side\s+to\s+win\b`, "i"),
  };
}

/**
 * True when a double-chance pick's reasoning names a different pairing and
 * never its own: the text argues for a bet we are not offering.
 */
export function argueDifferentPairing(reasoning: string, selectionValue: string, home: string, away: string): boolean {
  const patterns = pairingPatterns(home, away);
  const own = patterns[selectionValue];
  if (!own || !reasoning) return false;
  if (own.test(reasoning)) return false;
  return Object.entries(patterns).some(([value, re]) => value !== selectionValue && re.test(reasoning));
}

type Prose = { matchPreview?: string; keyFactors?: string[]; predictions?: Array<{ marketType?: string; selection?: unknown; reasoning?: string }>; correctScore?: { reasoning?: string } | null };

/**
 * The reader-clarity pass over one draft. Returns the cleaned copy, what was
 * changed (for the log), the indices of picks dropped for arguing a different
 * selection, and whether every pick that had reasoning was lost.
 */
export function applyReaderClarity<T extends Prose>(
  output: T,
  ctx: { home: string; away: string; evidenceText: string },
): { output: T; removed: string[]; dropped: number[]; emptied: boolean } {
  const names = initialledNames(ctx.evidenceText);
  const removed: string[] = [];
  const tidy = (text: string | undefined, extraBad: (t: string) => string[] = () => []): string | undefined => {
    if (typeof text !== "string" || !text) return text;
    const named = fixPhrases(surnamesOnly(text, names, [ctx.home, ctx.away]));
    const bad = new Set<string>([...named.split(SENTENCES).filter((s) => DATA_CAVEAT.test(s)), ...extraBad(named)]);
    removed.push(...bad);
    return removeSentences(named, bad);
  };
  const dropped: number[] = [];
  const predictions = output.predictions?.map((p, i) => {
    const reasoning = tidy(p.reasoning, (t) => offPickSentences(t, String(p.marketType ?? "")));
    const value = (p.selection as { value?: string } | null)?.value;
    if (p.marketType === "DOUBLE_CHANCE" && typeof value === "string" && argueDifferentPairing(reasoning ?? "", value, ctx.home, ctx.away)) dropped.push(i);
    return { ...p, reasoning };
  });
  const kept = predictions?.filter((_, i) => !dropped.includes(i));
  const companionReasoning = output.correctScore ? tidy(output.correctScore.reasoning) : undefined;
  const correctScore = output.correctScore
    ? (companionReasoning?.trim() ? { ...output.correctScore, reasoning: companionReasoning } : null)
    : output.correctScore;
  const cleaned = {
    ...output,
    ...(output.matchPreview !== undefined ? { matchPreview: tidy(output.matchPreview) } : {}),
    ...(output.keyFactors ? { keyFactors: output.keyFactors.map((f) => tidy(f) ?? "").filter((f) => f.trim()) } : {}),
    ...(kept ? { predictions: kept } : {}),
    ...(output.correctScore !== undefined ? { correctScore } : {}),
  } as T;
  const hadReasoning = (output.predictions ?? []).some((p) => !!p.reasoning?.trim());
  const emptied = hadReasoning && !(kept ?? []).some((p) => !!p.reasoning?.trim());
  return { output: cleaned, removed, dropped, emptied };
}
