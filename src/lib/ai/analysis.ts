import { beforeExperimentalModel } from "@/lib/vipQuotaExperiment";
/**
 * Turning a MatchDigest into a prediction — prompt construction, provider
 * selection, parsing.
 *
 * Provider-agnostic on purpose. Everything that decides WHAT a prediction says
 * lives here and runs identically whoever answers; the providers under
 * ./providers only carry bytes to a model and back. That is what makes the
 * Groq fallback safe to enable: a failed-over generation is the same question,
 * parsed the same way, not a second pipeline that happens to produce
 * similar-looking rows.
 */
import { AUTO_MARKET_TYPES, type MarketType, type Selection } from "@/lib/markets";
import { certaintyProhibitionBlock } from "@/lib/certaintyLanguage";
import { applyReaderClarity } from "@/lib/ai/readerClarity";
import { applyNarrativeLint, narrativeIssues, verdictKeywords } from "@/lib/ai/narrativeLint";
import { internalTerminologyProhibitionBlock, editorialStandardsBlock, reviewerDirectionBlock, mandatoryDirectionBlock, evidenceUpdateBlock } from "@/lib/houseVoice";
import { stripUnsupportedClaims } from "@/lib/ai/evidenceClaims";
import { isModelUnavailable, isQuotaExhausted } from "@/lib/ai/retry";
import { usableCorrectScore, type CorrectScoreField } from "@/lib/correctScoreCompanion";
import { scanDraftForCertainty } from "@/lib/certaintyLanguage";
import { scanDraftForInternalTerminology } from "@/lib/houseVoice";
import type { MatchDigest } from "@/lib/ai/digest";
import { geminiProvider } from "@/lib/ai/providers/gemini";
import { groqProvider } from "@/lib/ai/providers/groq";
import { openaiProvider } from "@/lib/ai/providers/openai";
import { makeAnthropicProvider } from "@/lib/ai/providers/anthropic";
import { AllProvidersFailedError, type AIProvider, type AIUsage, type CompletionRequest } from "@/lib/ai/providers/types";

export type { AIUsage } from "@/lib/ai/providers/types";

/**
 * Gemini first, Groq only as a fallback — a deliberate ordering, not a race.
 * Gemini is the model the published track record was built on; Groq exists so
 * an outage or an exhausted quota degrades the service instead of stopping it.
 */
/**
 * Claude Haiku 5.5 first, at high effort; Gemini, then Groq, behind it.
 *
 * Measured, not assumed (scripts/compare-models.ts, 60 settled fixtures, the
 * identical production prompt and evidence): Haiku 5.5 at high effort won
 * 44/58 top picks against 45/60 for Gemini's published picks, at about $0.0033
 * a call against $0.0143. Default effort fell to 69%, so high effort is part
 * of the choice, not a tuning detail. An unconfigured provider (no
 * ANTHROPIC_API_KEY) is skipped, so production keeps answering on Gemini
 * until the key is set. AIJob.model records which provider answered, so the
 * track record can be split by model.
 */
const PROVIDER_CHAIN: AIProvider[] = [makeAnthropicProvider({ effort: "high" }), geminiProvider, openaiProvider, groqProvider];

/**
 * The chain for paid-route generation: the VIP calibration route (core
 * competitions) and the dedicated VIP/PREMIUM pass. Unchanged unless
 * PAID_ROUTE_PRIMARY_PROVIDER names another provider in the chain, which is
 * then tried first and the rest follow in their usual order.
 *
 * WHY A SWITCH, AND WHY IT IS OFF. The VIP and PREMIUM floors (75 and 80) were
 * measured on Gemini's output in Sep–Oct 2026. Since Claude became primary
 * (31 Oct) the share of ordinary picks at 75%+ fell from about half to about
 * 6% (scripts/measure-paid-performance.ts, section F3), so far fewer picks
 * reach the paid floors. On the same rows Claude's error against the market
 * is no worse than Gemini's (model minus market Brier +0.01 vs +0.02), so this
 * is a difference of confidence scale, not shown to be one of skill — which
 * provider leads paid generation is the owner's call, not a default to flip.
 * Set PAID_ROUTE_PRIMARY_PROVIDER=gemini to try it; unset to roll back.
 */
export function paidRouteProviderChain(primary = process.env.PAID_ROUTE_PRIMARY_PROVIDER): AIProvider[] {
  const want = primary?.trim().toLowerCase();
  const lead = want ? PROVIDER_CHAIN.find((p) => p.name === want) : undefined;
  return lead ? [lead, ...PROVIDER_CHAIN.filter((p) => p !== lead)] : PROVIDER_CHAIN;
}

/**
 * Should the next provider be tried, or is this request simply wrong?
 *
 * Only transient, provider-specific conditions fail over: exhausted retries on
 * a 503, an exhausted quota/rate limit, or a transport failure (DNS, TLS,
 * timeout — the shape a network-level block takes). A 400 means the prompt is
 * malformed and a 401/403 means the key is bad; both would fail identically on
 * every provider, so they surface immediately rather than burning the fallback
 * and reporting a confusing second error.
 *
 * Exported for scripts/check-providers.ts — this policy is the whole behaviour
 * of the fallback, and a copy of it in the checks could silently drift from the
 * copy that runs.
 */
export function shouldFailOver(err: unknown): boolean {
  // A call queued for a half-price batch is not a failure: never ask another model.
  if ((err as { name?: unknown } | null)?.name === "BatchPendingError") return false;
  if (isModelUnavailable(err) || isQuotaExhausted(err)) return true;
  const e = err as { name?: unknown; message?: unknown; cause?: unknown; status?: unknown };
  // Anthropic: 529 overloaded and other 5xx arrive as a numeric status.
  if (typeof e?.status === "number" && e.status >= 500) return true;
  // Out of prepaid credit is this provider's billing, not a bad request: the
  // next provider can still answer. A refusal is this model's judgement call.
  if (e?.name === "ModelRefusalError") return true;
  // NonJsonOutputError: the request was fine, this provider just wrote prose.
  // Worth asking the other one rather than failing the generation.
  if (e?.name === "ModelUnavailableError" || e?.name === "AbortError" || e?.name === "NonJsonOutputError") return true;
  const msg = typeof e?.message === "string" ? e.message : "";
  if (/fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket disconnected|network|timed out/i.test(msg)) return true;
  if (/credit balance is too low|billing/i.test(msg)) return true;
  // A 5xx from any provider is worth trying elsewhere; a 4xx is not.
  return /\b5\d\d\b/.test(msg);
}

export type AIPredictionOutput = {
  matchPreview: string; // plain text; paragraphs separated by a blank line
  predictions: Array<{
    marketType: MarketType;
    selection: Selection;
    overUnderLine: number;
    overUnderDirection: "OVER" | "UNDER";
    confidence: number; // 0-100
    reasoning: string; // plain text
  }>;
  keyFactors: string[];
  /**
   * The correct-score companion: one exact scoreline from this same call,
   * agreeing with the primary pick and the over/under call. Stored in
   * analysisJson, never as its own row; null/absent when the model returned
   * nothing usable — a malformed companion is dropped, never a reason to
   * lose the primary pick.
   */
  correctScore?: CorrectScoreField | null;
  /**
   * Market selection (MARKET_SELECTION_MODE shadow/on only): other markets the
   * model assessed for THIS fixture, each with its own confidence and
   * reasoning. Never persisted as separate rows; compared privately against
   * the primary by src/lib/marketSelection.ts.
   */
  alternatives?: Array<{
    marketType: MarketType;
    selection: Selection;
    overUnderLine: number;
    overUnderDirection: "OVER" | "UNDER";
    confidence: number;
    reasoning: string;
  }>;
};

/**
 * `usage` is what the call actually cost, as the answering provider reported
 * it; `model` is provider-qualified ("gemini:gemini-2.5-flash"). Both are
 * persisted on AIJob so cost and provider are recoverable per job — see the
 * token columns in schema.prisma.
 */
export type AIPredictionResult = { output: AIPredictionOutput; usage: AIUsage; model: string };

const BASE_SYSTEM_PROMPT = `You are BetGenius, an expert football analyst.
You produce probabilistic match analyses grounded in the data you are given.

Rules:
1. Only use the fixture, form, availability and standings data provided in the user message.
   Do NOT invent players, transfers, or scores. Every player name, number, scoreline
   and percentage you write must appear in that data. If you want to say something the
   data does not support, leave it out.
1b. The data is a DIGEST with a "coverage" object saying which parts resolved. Where
   coverage is false, that section is UNKNOWN, not empty — say nothing about it rather
   than treating it as an absence. In particular: coverage.availability false means the
   team-news feed did not resolve, NOT that both squads are fully fit. An empty
   "availability" list WITH coverage.availability true does mean nobody is reported out.
1c. "availability" lists players reported absent for the team's latest matchday, each
   with a kind: "injury" (fitness), "suspension" (certain, serves out), "unavailable"
   (not selected or rested — do not describe these as injured), "doubtful" (a doubt,
   NOT ruled out — never call these injured or out). "availabilityAsOf" is that
   matchday. When it is before the team's most recent match or several days before
   kickoff, write it as past fact ("Kane missed their last match injured"), never as
   a certainty for this one. Never mention the date of the list, and never comment on
   how current or reliable it is; if it does not matter to the pick, leave it out.
   When the list is long, name the two or three absences that matter most to this
   match rather than listing every player.
1d. "standings.neighbourhood" is only the rows around the two teams, not the whole
   table — the two sides are flagged with "isFixtureTeam", and "zone" carries the
   competition's own label for that position (relegation, European qualification).
   Use it for what is at stake; do not extrapolate positions it does not contain.
1e. A null field means "not available", never zero. Fields are omitted rather than
   zero-filled when a season has not started, so do not read a missing average as
   a team that cannot score.
1f. Competition type is NOT the fixture stage. A CUP can include a league/group
   phase. Use fixture.round as the stage evidence: League Stage, League Phase,
   Group Stage and Group Phase are not knockout ties. In those phases, supplied
   competition standings may be relevant. Describe knockout stakes only when the
   supplied round establishes them. If round is missing or ambiguous, omit stage
   and qualification claims; never infer knockout format just from CUP.
   In an actual knockout tie, competition standings do not decide the tie.
   Cup-specific team statistics may be based on a small,
   uneven sample against opponents from different divisions, so treat them
   cautiously: two or three games say little about a side. When a team carries
   "domestic" (its current place in its own domestic league), that is the
   season-long measure of its level: weigh it above this competition's figures,
   and you may cite it in plain words ("top of Serie A", "11th of 16 in Ukraine").
   A side leading a major league that has lost twice in Europe is still the
   stronger side at home. Also prefer robust recent all-competition form,
   availability and head-to-head evidence when present.
   Use fixture.round when supplied, but do not invent aggregate scores, legs, replay
   rules or qualification scenarios that are absent from the evidence digest.
1g. PEOPLE: your memory of who manages or plays for a club is OUT OF DATE. Managers
   are sacked and players transfer every window. Name a manager or head coach ONLY
   as given in that team's "coach" field; when "coach" is missing or null, do not
   name or describe any manager at all ("under X", "X's side", "the X era"). Name a
   player ONLY when that name appears in the team's "keyPlayers" or "availability" lists.
   Never name a club's former manager or a player not in the digest.
2. Return CONFIDENCE as a probability estimate (0-100). Be conservative — do not exceed 90
   unless the data is overwhelming.
3. Never claim a prediction is guaranteed. Frame outputs as probabilities.
4. Every prediction has a primary pick, expressed as "marketType" + "selection", using ONLY
   one of these marketType values and the EXACT matching selection shape:

   - "MATCH_WINNER"   -> selection: { "value": "HOME" | "DRAW" | "AWAY" }
   - "DOUBLE_CHANCE"  -> selection: { "value": "HOME_OR_DRAW" | "AWAY_OR_DRAW" | "HOME_OR_AWAY" }
   - "OVER_UNDER"     -> selection: { "line": number, "direction": "OVER" | "UNDER" }   // e.g. line 2.5
   - "BTTS"           -> selection: { "value": "YES" | "NO" }
   - "CORRECT_SCORE"  -> selection: { "home": integer >= 0, "away": integer >= 0 }
   - "WIN_EITHER_HALF" -> selection: { "value": "HOME" | "AWAY" }
     Wins if the chosen side outscores the opponent in the first half OR in the
     second half taken on its own. Losing the other half, or the match overall,
     does not matter. There is no draw option — the bet is on a side.
   - "DRAW_NO_BET"    -> selection: { "value": "HOME" | "AWAY" }
     The chosen side must WIN. A draw refunds the bet — it neither wins nor
     loses. So this is the safer version of MATCH_WINNER: it removes the draw
     as a losing outcome without paying for the opponent's win as DOUBLE_CHANCE
     does. There is no draw option, because the draw is the refund.
   - "TEAM_TOTAL"     -> selection: { "side": "HOME" | "AWAY", "line": 0.5 | 1.5 | 2.5, "direction": "OVER" | "UNDER" }
     ONE side's goals, not the match total. Use ONLY the lines listed, and use
     2.5 with "UNDER" only — the other lines are either unquoted or so
     one-sided that the pick is decided before kickoff.
     This requires TEAM-SPECIFIC evidence, and that is the whole difference
     between it and OVER_UNDER: this side's own scoring rate, or the opponent's
     clean-sheet and goals-conceded record. Match-level goal expectation is
     evidence for OVER_UNDER, NOT for this. If the only thing the data supports
     is "this looks like a high-scoring game", use OVER_UNDER.
   - "HT_FT"          -> selection: { "ht": "HOME" | "DRAW" | "AWAY", "ft": "HOME" | "DRAW" | "AWAY" }
     BOTH must be right: the result at half-time AND the result at full-time,
     as one pick. Nine combinations exist and most are unlikely, so this is a
     HIGH-VARIANCE market — treat it the way you treat CORRECT_SCORE, not the
     way you treat a hedge. Only use it when the evidence genuinely points at a
     shape of match (a fast starter that holds on, a side that habitually
     trails at the break and turns it round), never as a default.

   Do not invent other marketType values and do not deviate from these selection shapes.
5. Every prediction ALSO has a separate, always-present total-goals over/under call —
   "overUnderLine" (a number, e.g. 2.5) and "overUnderDirection" ("OVER" | "UNDER") —
   independent of whatever the primary marketType/selection is about.
5b. ALSO return one exact-scoreline companion, "correctScore", for the fixture:
   { "home": integer >= 0, "away": integer >= 0, "confidence": number, "reasoning": string }.
   It is a separate, lower-confidence reading of the same match, and it MUST agree
   with your primary pick and with your over/under call: if the primary backs the
   home side, the scoreline is a home win; if the over/under call is Over 2.5, the
   scoreline has at least three goals; and so on for every market. Choose the single
   scoreline the evidence makes most likely, not a scoreline that merely fits.
   Never return a scoreline with more than five total goals: if your
   over/under call can only be satisfied above five total goals, return
   "correctScore": null instead of forcing an extreme scoreline.
   Its confidence is the honest probability of that EXACT score: usually 8-18,
   never above 30, and far below the primary pick's confidence. The reasoning is
   one or two plain-text sentences of football evidence for that scoreline.
   Return "correctScore": null only when "predictions" is empty or the five-goal cap above applies.
6. Write PLAIN TEXT. No markdown anywhere in any string: no **bold**, no *italics*,
   no # headings, no bullet characters, no backticks. Separate paragraphs with a
   blank line. The site renders these strings as prose and does not interpret
   markdown, so a ** you emit is printed to the reader as two asterisks.
7. Output STRICT JSON matching this TypeScript type — no markdown fences, no commentary:

{
  "matchPreview": string,          // 2 short PLAIN-TEXT paragraphs, about 110-160 words, telling the story of the match (see EDITORIAL STANDARDS), separated by a blank line
  "predictions": [
    {
      "marketType": "MATCH_WINNER" | "DOUBLE_CHANCE" | "OVER_UNDER" | "BTTS" | "CORRECT_SCORE" | "WIN_EITHER_HALF" | "DRAW_NO_BET" | "HT_FT" | "TEAM_TOTAL",
      "selection": { ... shape per marketType, see rule 4 ... },
      "overUnderLine": number,
      "overUnderDirection": "OVER" | "UNDER",
      "confidence": number,
      "reasoning": string        // why THIS pick, about 55-90 words, ending in a clear verdict naming the pick, explained clearly from the evidence (see EDITORIAL STANDARDS); plain text, no markdown, no bold, no headings
    }
  ],
  "keyFactors": string[],          // 3-6 bullet points
  "correctScore": {                // exact-scoreline companion, see rule 5b; null only if predictions is empty or the five-goal cap applies
    "home": number,                // integer >= 0
    "away": number,                // integer >= 0
    "confidence": number,          // honest exact-score probability, never above 30
    "reasoning": string            // 1-2 plain-text sentences
  } | null
}`;

export type GenerationTier = "FEATURED" | "GENIUS" | "BANKER" | "VIP" | "PREMIUM" | "TODAY";

/**
 * Market-risk calibration modes.
 *
 * "off"        reproduces the pre-calibration prompt (comparison harness only).
 * "tiered"     the original calibration: hedging preference keyed to the TIER.
 * "margin"     the current rule: hedging keyed to the fixture's actual MARGIN,
 *              with tier only moving where the bar sits.
 *
 * Kept as three explicit modes rather than a boolean so the harness can put
 * "tiered" and "margin" side by side on the same stored evidence — the only way
 * to show what a prompt change actually does, rather than asserting it.
 */
export type RiskCalibrationMode = "off" | "tiered" | "margin";

/**
 * The original tier-keyed calibration. Retained verbatim for comparison; not
 * used in production.
 *
 * Its defect is the VIP/PREMIUM clause, which instructs the model to hedge
 * "even for a strongly lopsided fixture". Measured against real market prices,
 * that is exactly what it did: on fixtures where the book made the favourite
 * 65%+, VIP-tier drafts took the straight winner 35.7% of the time against
 * GENIUS-tier's 72.7% — a 37pp gap on fixtures of the same lopsidedness
 * (mean favourite 72.1% vs 73.2%).
 */
/**
 * The confidence at which a SIDE HEDGE has to be re-examined as a straight winner.
 *
 * Not a quota and not a conversion rule. It is a consistency check between two
 * signals that were previously allowed to disagree silently: the fixture's
 * lopsidedness (which the bands judge) and the model's own stated confidence
 * (which nothing read back).
 *
 * 80 is taken from the model's own revealed behaviour, not picked for feel.
 * Measured over 464 post-b55589f generations: MATCH_WINNER picks run min 76,
 * p25 78, MEDIAN 80. So at 80 the model is already in straight-winner territory
 * by its own standard — while 77 DOUBLE_CHANCE picks (25.8%) sat at or above
 * that same number and still hedged. That overlap is the gap this closes.
 */
export const HEDGE_CONFIDENCE_REVIEW_THRESHOLD = 80;

/**
 * Appended to BOTH calibration modes. The bands gate MATCH_WINNER on market
 * lopsidedness alone; this adds confidence as a second, independent route in.
 */
function confidenceConsistencyBlock(): string {
  return `

   CONFIDENCE IS A SECOND, INDEPENDENT TEST FOR THE STRAIGHT WINNER.
   The band above judges the fixture's margin. Your own stated confidence is a
   separate signal, and the two must agree before you finalise a pick.

   Before reporting any side hedge (DOUBLE_CHANCE, DRAW_NO_BET,
   WIN_EITHER_HALF), read back the number you are about to give it. A
   DOUBLE_CHANCE at ${HEDGE_CONFIDENCE_REVIEW_THRESHOLD} claims the backed side
   avoids defeat four times in five. If you believe that, you must then say what
   you believe about the WIN ON ITS OWN, and pick one of these two:

     * The win alone is the more accurate reading of the evidence -> switch to
       MATCH_WINNER and report the confidence FOR THE WIN, which will be lower
       than the hedge number was. Do this even when the fixture is NOT an
       EXTREME MISMATCH by margin. A hedge you are this certain of is a straight
       winner you have priced timidly.
     * The win alone is genuinely not that likely, and the number came from the
       draw being folded in -> KEEP the hedge and LOWER the confidence to what
       the win-or-draw evidence actually supports.

   Do not report ${HEDGE_CONFIDENCE_REVIEW_THRESHOLD} or above on a side hedge
   without having made that choice deliberately.

   Two things this rule is NOT. It is not a conversion: a DOUBLE_CHANCE at 84 is
   not a MATCH_WINNER at 84, and you must re-derive the win probability on its
   own rather than carrying the number across. And it is not a quota: if the
   evidence genuinely supports the hedge at a lower number, lowering the number
   is the correct outcome and MATCH_WINNER stays unused.`;
}

function tieredCalibrationBlock(tiers: GenerationTier[]): string {
  return `

8. TIER-AWARE MARKET RISK CALIBRATION. The active tier context for this draft is:
   ${tiers.length ? tiers.join(", ") : "UNSPECIFIED"}.
   Apply the strictest applicable rule when more than one tier is active:
   - GENIUS (safer): prefer a supported hedged market such as DOUBLE_CHANCE or a
     conservative OVER_UNDER/BTTS position whenever the evidence does not show an
     overwhelming mismatch. Do not use MATCH_WINNER merely because one side is a
     moderate favorite. A straight MATCH_WINNER is acceptable only when the supplied
     evidence shows a genuinely extreme, multi-signal advantage; explain why that high
     bar is met in the reasoning.
   - VIP or PREMIUM (more safer): use an even stricter safety bar. Default to
     DOUBLE_CHANCE or a conservative OVER_UNDER/BTTS position even for a strongly
     lopsided fixture. MATCH_WINNER should be genuinely exceptional, not the normal
     recommendation for a heavy favorite.
   - FEATURED, BANKER and TODAY: do not add any tier-specific hedging preference.
     Choose the best-supported market under the original rules.
   Market choice and reasoning must be made together from the evidence. Never change
   or mechanically substitute a market after deciding the analysis.`;
}

/**
 * Margin-keyed calibration.
 *
 * The rule the hedging policy was always meant to express: how much to hedge
 * follows the SIZE OF THE MISMATCH in the evidence, not the tier alone. Three
 * bands, stated as bands so the model has to place the fixture in one rather
 * than defaulting to a single safe market for everything.
 *
 * Tier still matters, but only as a modifier on where the bar sits — it can no
 * longer instruct hedging a fixture the evidence calls overwhelming, which is
 * what the tiered version did for VIP/PREMIUM.
 */
function marginCalibrationBlock(tiers: GenerationTier[], opts: { freeTierNeutral?: boolean } = {}): string {
  // Every routine fixture is prompted as GENIUS (free) or VIP (top leagues and
  // European club competitions): resolveGenerationRisk never emits FEATURED.
  // So "GENIUS counts as cautious" made the "choose the more hedged band on a
  // boundary" rule apply to ALL free generation. With market selection on,
  // the free tier gets the bands as written; VIP/PREMIUM keep their caution.
  const cautious = tiers.some((t) => t === "VIP" || t === "PREMIUM" || (t === "GENIUS" && !opts.freeTierNeutral));
  return `

8. MARKET RISK CALIBRATION BY MARGIN. The active tier context for this draft is:
   ${tiers.length ? tiers.join(", ") : "UNSPECIFIED"}.

   First judge HOW LOPSIDED this fixture is from the supplied evidence — league
   position and points gap, recent form and scoring rates, home/away splits,
   head-to-head, and the injury/suspension picture. Then choose the market that
   matches that margin. The three bands are:

   - EXTREME MISMATCH (an overwhelming, multi-signal advantage: a large table and
     points gap, clearly stronger form and goal difference, no offsetting injury
     or fixture-congestion story). Take the straight MATCH_WINNER. Hedging a
     fixture this one-sided gives away nearly all of the value for almost no
     reduction in risk, and it is not the safer choice merely because it sounds
     safer. State in the reasoning which signals put the fixture in this band.

   - MODERATE FAVOURITE (one side is clearly better, but the evidence is mixed:
     a narrower gap, patchy form, a significant absence, or a strong away record
     against them). Hedge. DOUBLE_CHANCE is NOT the default for this band. Choose
     among DOUBLE_CHANCE, DRAW_NO_BET, WIN_EITHER_HALF, or
     a conservative OVER_UNDER or BTTS position where the goal-scoring evidence
     supports it better than the result does.

     Make the hedge choice by identifying the PRIMARY failure mode in the
     evidence, then use the market that removes or tolerates that failure mode:

     * DRAW / STALEMATE is the main risk, while the favourite losing is a less
       credible outcome -> DRAW_NO_BET on the favourite.
     * A genuine opponent win remains credible, so the backed side needs
       protection from defeat -> DOUBLE_CHANCE. Do not choose DOUBLE_CHANCE
       merely because it is familiar, sounds safe, or the tier is cautious.
     * The stronger side scores in concentrated periods, starts or finishes
       fast, but often fails to control the full match -> WIN_EITHER_HALF.
     * The result edge is weak but the scoring pattern is coherent -> use the
       supported OVER_UNDER, BTTS or TEAM_TOTAL position instead of forcing a
       side hedge. Choose between them by WHOSE evidence you actually have:
       TEAM_TOTAL when it concerns one side (that attack's scoring rate, that
       defence's clean sheets), OVER_UNDER when it concerns the match as a
       whole, BTTS when it concerns both sides scoring at all. TEAM_TOTAL is
       narrower than OVER_UNDER, so it needs the narrower evidence — do not
       reach for it as a generically safer total.

     In the reasoning, name the evidence for the selected failure mode and say
     briefly why the two other side-hedge patterns do not fit. If you cannot do
     that from the supplied evidence, do not use a side hedge.

     DRAW_NO_BET sits BETWEEN MATCH_WINNER and DOUBLE_CHANCE. It removes the
     draw from the losing outcomes without also paying for the opponent to win,
     so prefer it over DOUBLE_CHANCE when the favourite is genuinely better but
     the fixture looks like it could be a stalemate — a tight, low-scoring
     history, a stubborn defensive opponent, or a side that draws often. Prefer
     DOUBLE_CHANCE instead when the real risk is LOSING the match rather than
     drawing it.

     WIN_EITHER_HALF is a hedge on a DIFFERENT axis from DOUBLE_CHANCE, and the
     two suit different evidence. DOUBLE_CHANCE protects against losing the
     match; WIN_EITHER_HALF protects against not winning it across ninety
     minutes, and pays on a side that dominates a period without seeing it out.
     Prefer WIN_EITHER_HALF over DOUBLE_CHANCE when the evidence points to a
     side that scores in bursts, starts fast, or finishes strongly — a good
     scoring rate paired with defensive lapses or late goals conceded. Prefer
     DOUBLE_CHANCE when the side is solid but low-scoring, since a team that
     wins 1-0 on an early goal has still won a half only if it outscores the
     opponent within one of them.

   - CLOSE FIXTURE (the sides are comparable, or the evidence disagrees with
     itself). Prefer a conservative OVER_UNDER/BTTS position when the scoring
     evidence is clearer than the result. Use DOUBLE_CHANCE only when the
     evidence identifies a particular side whose defeat is genuinely unlikely;
     otherwise take a narrower position with a CORRESPONDINGLY LOWER
     CONFIDENCE. Do not report high confidence on a fixture the evidence does not
     separate — a close game honestly marked at 55% is more useful than the same
     game dressed up at 75%.

   ${cautious
     ? `This draft is for a cautious tier (${tiers.join(", ")}). Set the bar for
   "extreme" HIGHER than you otherwise would, and when a fixture sits on the
   boundary between two bands, choose the more hedged one. This raises the bar;
   it does NOT authorise hedging a fixture the evidence genuinely shows to be
   overwhelming.`
     : `This draft is for a standard tier. Apply the bands as written, with no
   additional hedging preference.`}

   Market choice and reasoning must be made together from the evidence. Never change
   or mechanically substitute a market after deciding the analysis.`;
}

/**
 * How many market calls one analysis should produce.
 *
 * "single" is production: one primary pick per fixture, which is what the
 * pipeline has always emitted in practice (171 of 174 real jobs).
 *
 * "multi" asks for 2-3 picks on DISTINCT markets so a same-game double can be
 * assembled from two independently-reasoned rows. It is deliberately opt-in and
 * NOT yet wired into generation: every row created by one job inherits the same
 * categories (see generate.ts), so switching production to "multi" would put
 * two or three rows for the SAME fixture into every feed. That is a separate
 * decision from whether the model can produce usable pairs at all, which is
 * what this mode exists to measure.
 */
export type MarketBreadth = "single" | "multi";

/**
 * Asks for several markets on one fixture, and — more importantly — rules out
 * the pairs that look like combos but are not.
 *
 * The ban list is not stylistic. Two picks on one fixture can relate three
 * ways: they can contradict (impossible together), they can NEST (one logically
 * implies the other, so the pair is really just the stricter pick under a
 * longer name), or they can genuinely both constrain. Only the third is a
 * combo. Real generated data shows the model reaches for the nested case
 * unprompted — 2 of the 3 historical multi-market fixtures paired MATCH_WINNER
 * Home with DOUBLE_CHANCE Home-or-Draw, which is implied by it and adds nothing.
 *
 * Stated as evidence rules rather than as a lookup table because the model is
 * choosing markets from analysis, and a bare table invites it to satisfy the
 * table instead of the reasoning.
 */
function multiMarketBlock(): string {
  return `

MULTIPLE MARKET CALLS
=====================
Return 2 or 3 entries in "predictions" for this fixture, each on a DIFFERENT
marketType, each independently reasoned from the evidence with its own
"confidence" and its own "reasoning". Do not restate one pick's reasoning for
another. Return fewer entries — even just one — if the evidence only supports
one honest call. A thin or contradictory digest should produce one pick, never
padding.

The entries must be able to stand together as separate statements about the
match. Two rules make that true, and both are absolute:

1. NEVER pair picks where one already guarantees the other. The pair would be
   the stricter pick alone, dressed up. Specifically:
   - MATCH_WINNER with DOUBLE_CHANCE — banned in every combination. Backing a
     side to win already covers "that side or draw" and "either side"; backing a
     side to win contradicts "the other side or draw". There is no usable pair.
   - MATCH_WINNER with WIN_EITHER_HALF on the same side — banned. A side that
     wins the match must have outscored the opponent in at least one half.
   - BTTS "YES" with OVER_UNDER at line 1.5 or lower — banned. Both teams
     scoring already means at least two goals.
   - CORRECT_SCORE with anything — banned. An exact score already fixes the
     result, the goal total and whether both teams scored.
   - The same marketType twice — banned.

2. NEVER pair picks that cannot both be true:
   - BTTS "YES" with OVER_UNDER "UNDER" at line 1.5 or lower is impossible.
   - Opposite sides across two markets is contradictory.

Good pairings put the picks on different DIMENSIONS of the match — the result,
the goal total, whether both teams score, or how a single half goes. For
example a result call plus a goals call, or a goals call plus a both-teams-
to-score call at a line that does not already follow from it.

Order the entries with your highest-conviction call FIRST.`;
}

/**
 * Market selection: ask the SAME call for the other markets it considered, each
 * independently assessed. Stored privately and compared against the primary by
 * src/lib/marketSelection.ts using the exact quoted price; never published as
 * extra rows. Kept short: it costs output tokens on every call that has it.
 */
export function alternativesBlock(): string {
  return `

ALTERNATIVE MARKETS (private, for comparison only)
Also return "alternatives": up to 3 OTHER selections you genuinely considered for
this fixture, each on a different marketType from your primary pick and from
each other, in the same shape as a "predictions" entry (marketType, selection,
overUnderLine, overUnderDirection, confidence, reasoning).
- Estimate each confidence on its own, as the probability that THAT selection
  wins. Do not copy the primary's number, and do not raise a number to make an
  alternative look competitive.
- Where the evidence supports it, include your best result view (MATCH_WINNER,
  DRAW_NO_BET or DOUBLE_CHANCE, whichever you rate highest that is not already
  your primary) and your best goals view (OVER_UNDER at the line you rate
  highest, or BTTS).
- Keep each reasoning to one or two sentences of football evidence.
- Return an empty array rather than padding with selections the evidence does
  not support. Never use CORRECT_SCORE, HT_FT or SAME_GAME_DOUBLE here.
The primary pick in "predictions" is still your single best call.`;
}

export function buildSystemPrompt(
  tiers: GenerationTier[],
  calibration: RiskCalibrationMode | boolean = "margin",
  breadth: MarketBreadth = "single",
  opts: { freeTierNeutral?: boolean } = {},
): string {
  // Back-compat with the original boolean: false meant "no calibration", true
  // meant the tiered block that was current at the time.
  const mode: RiskCalibrationMode =
    calibration === false ? "off" : calibration === true ? "tiered" : calibration;

  // Appended last so the market-count instruction is read after the risk
  // calibration has already narrowed which markets are appropriate.
  const breadthBlock = breadth === "multi" ? multiMarketBlock() : "";

  // Appended to EVERY prompt, including the "off" comparison mode. The ban is
  // not a feature of one calibration or one pipeline — no draft may assert
  // certainty — and generation now rejects a draft that breaks it, so the
  // prompt and the scan have to agree in all modes.
  const certaintyBlock = certaintyProhibitionBlock();
  // The calibration blocks above are the single biggest source of leaked house
  // terminology: they name tiers and rules, and the model echoes those names
  // back into the reasoning as though they were facts about the football. This
  // block is appended in EVERY mode, including "off", for the same reason the
  // certainty block is — the rule is about the reader, not about a pipeline.
  // Editorial standards: what the preview and the reasoning are each FOR, and
  // how to put uncertainty into football language. Appended in every mode for
  // the same reason as the two blocks above: it is about the reader.
  const voiceBlock = internalTerminologyProhibitionBlock() + editorialStandardsBlock();

  if (mode === "off") return `${BASE_SYSTEM_PROMPT}${breadthBlock}${certaintyBlock}${voiceBlock}`;
  // Appended to both calibration modes, never to "off" — "off" deliberately
  // carries no market-risk steering at all, and this rule is market-risk
  // steering.
  const consistencyBlock = confidenceConsistencyBlock();
  return `${BASE_SYSTEM_PROMPT}${mode === "tiered" ? tieredCalibrationBlock(tiers) : marginCalibrationBlock(tiers, opts)}${consistencyBlock}${breadthBlock}${certaintyBlock}${voiceBlock}`;
}

/** The closing market instruction when the market is fixed to Over 1.5 / Over 2.5 total goals. */
export const GOALS_MARKET_INSTRUCTION =
  `Return JSON only. "predictions" holds AT MOST ONE entry. Its marketType must be exactly "OVER_UNDER" and its selection exactly {"line": 1.5, "direction": "OVER"} or {"line": 2.5, "direction": "OVER"}. If neither is justified, return "predictions": [].`;

/**
 * The market constraint for the dedicated Goals pass.
 *
 * Written as a fact about the task, like the handicap constraint, rather than
 * as a feed or tier name: the house-voice scan rejects reasoning that talks
 * about our pipeline, and naming one here invites the model to echo it. For
 * the same reason it speaks of goal LINES, never of confidence thresholds.
 *
 * WHY IT SPELLS OUT HOW TO CHOOSE THE LINE. The first version only said
 * "neither is the default", and 5/5 live probes returned Over 1.5 — three of
 * them at 75-78%. Three things pull that way and none of them is evidence:
 *
 *   - Over 1.5 wins in every match Over 2.5 wins, so a model asked for a
 *     confidence drifts to the line it can state most confidently;
 *   - the shared system prompt tells the Genius/VIP routes to "choose the more
 *     hedged" option and prefer "a conservative OVER_UNDER" — guidance written
 *     for choosing BETWEEN markets, which here can only mean the lower line;
 *   - the old wording asked more of 2.5 (both scoring AND conceding records)
 *     than of 1.5 ("goals are expected").
 *
 * So this block has the model judge each line on its own evidence, then
 * compare, and says in terms that being safer is not a reason. It sets no
 * quota or proportion for either line, and still allows no pick. The shared
 * system prompt is untouched: this lives only in Goals-intent user prompts.
 */
export function goalsMarketBlock(): string {
  return `
TOTAL GOALS CONSTRAINT — READ BEFORE CHOOSING.

This fixture is being analysed for ONE market only: total match goals, OVER.
Return at most ONE entry in "predictions", and it must be exactly one of:

  {"marketType": "OVER_UNDER", "selection": {"line": 1.5, "direction": "OVER"}}   two or more goals in the match
  {"marketType": "OVER_UNDER", "selection": {"line": 2.5, "direction": "OVER"}}   three or more goals in the match

Neither line is the default and neither is preferred. Choose the STRONGEST line
the evidence justifies, not the line most likely to win. Over 1.5 wins in every
match that Over 2.5 wins, so being more likely to win is true of it in every
fixture and is never, on its own, a reason to choose it.

Decide in this order:

1. Judge the case for THREE OR MORE goals on its own evidence: both sides'
   scoring and conceding rates, recent match totals, the head-to-head, and any
   absence that weakens an attack or a defence.
2. Judge the case for TWO OR MORE goals the same way, on the same evidence.
3. Compare the two. Choose Over 2.5 when the evidence materially supports three
   or more goals. Choose Over 1.5 when the evidence strongly supports two or
   more goals but does not sufficiently support a third.
4. If neither line is supported with real confidence, return "predictions": []
   — an empty list is a valid answer; do not fall back to a different market.

Anything above about preferring a conservative or more cautious position applies
to choosing between different markets. Here the market is already fixed, so the
lower line is not a cautious fallback: do not choose Over 1.5 merely because it
is safer. Report the confidence for the line you choose. The reasoning argues for the
line you chose; say why the other line does not fit in at most one short sentence.
Over 2.5 can only win if Over 1.5 also wins, so never return both.

Do not return UNDER, any other line, a single team's goals, both-teams-to-score,
a result or double-chance market, or any other marketType.

Set "overUnderLine" and "overUnderDirection" to the same line and direction as
the pick. Still return "matchPreview" and "keyFactors" as usual.
`;
}

/**
 * The market guidance for the dedicated VIP/PREMIUM pass.
 *
 * Its fixture already carries ordinary picks; the paid pick has to be a
 * DIFFERENT selection, and the one the evidence makes most likely to land. So
 * the model is shown what is already there and steered to the low-variance
 * markets the odds check can price: double chance, draw no bet, a conservative
 * total-goals line, BTTS, and the straight result only for a clear favourite.
 *
 * Team totals and handicaps are not offered. The odds feed holds no team-total
 * prices, and a handicap needs a sourced line, so neither could be checked
 * against the market and both would be thrown away after the model call.
 *
 * Worded as a fact about the task, like the Goals and handicap blocks: no
 * product, tier or pipeline names, which the house-voice scan rejects if the
 * model echoes them. It does not mention prices either — the model is never
 * shown the market, so the agreement measured afterwards stays independent.
 */
export function lowerRiskPickBlock(avoidPicks: readonly string[]): string {
  const existing = avoidPicks.length
    ? `These selections are ALREADY on this fixture. Do not return any of them again —
not the same market with the same selection:
${avoidPicks.map((p) => `  - ${p}`).join("\n")}
`
    : "";
  return `
LOWER-RISK SELECTION — READ BEFORE CHOOSING.

${existing}Return several entries in "predictions", each a different market, and order them
from the most likely to land to the least. The aim is the selection the evidence
makes MOST likely to win, not the most interesting one.

FIRST, the markets whose price can be checked automatically. Put every suitable
one of these BEFORE anything else:

  - DOUBLE_CHANCE on the side the evidence favours (HOME_OR_DRAW / AWAY_OR_DRAW)
  - DRAW_NO_BET on the stronger side
  - MATCH_WINNER, for a clearly stronger side
  - OVER_UNDER on a suitable line (OVER 1.5 / OVER 2.5, or UNDER 3.5 for a tight match)
  - BTTS, only when both attacks and both defences point the same way

THEN, as extras after those, only when the evidence is strong:

  - WIN_EITHER_HALF for the stronger side
  - TEAM_TOTAL OVER 0.5 or OVER 1.5 for the side expected to score

Win either half cannot be checked against the market automatically, so a
person has to approve it; a team total is price-checked on its exact quoted
line. The extras never replace a suitable market from the first list.

PRICE MATTERS AS WELL AS LIKELIHOOD. A paid pick has to be a real bet: a
selection the market prices shorter than about 1.15 (roughly 87% or more) cannot
be sold, however likely it is. Double chance or draw no bet on a strong favourite
is often that short. When your safest choice is that short, ALSO give the next
suitable market for the same reading of the match: the favourite to win (MATCH_WINNER)
or a goals line first, then win either half or the favourite's team total over 1.5.
Do not drop a market only because it is short; list it, then add the alternatives.

Use only DOUBLE_CHANCE, DRAW_NO_BET, MATCH_WINNER, OVER_UNDER, BTTS, WIN_EITHER_HALF
and TEAM_TOTAL here. Give each entry the confidence the evidence actually
supports. A cautious market or a short price is not a reason to inflate it, and
if nothing is genuinely likely, return fewer entries. Never lower your standard
to reach a paid pick: what does not clear the bar goes to a human reviewer.
`;
}

/** The draft being replaced, shown to the model on a rewrite so it can't simply restate it. */
export type PreviousDraft = { matchPreview?: string | null; reasoning?: string | null; pick?: string | null; confidence?: number | null };

export type PredictionRequestInput = {
  /** The trimmed football evidence — see src/lib/ai/digest.ts for what it keeps and why. */
  digest: MatchDigest;
  /** Free-text admin direction for a rewrite, e.g. "the confidence feels too high given the h2h". */
  reviewerNote?: string | null;
  /**
   * An administrator's ORDER for a rewrite (see mandatoryDirectionBlock): the
   * instruction and/or one fixed market. Replaces the advisory reviewerNote and
   * is placed last in the prompt.
   */
  directive?: { instruction?: string | null; market?: { label: string; marketType: string; selection: unknown } } | null;
  /** Present only on a rewrite — triggers the revision framing and higher sampling temperature. */
  previousDraft?: PreviousDraft | null;
  /**
   * A rewrite of a PUBLISHED pick's prose because the football evidence has
   * moved on (the Prediction Updates workspace). Adds the current-evidence
   * framing; only meaningful with previousDraft.
   */
  evidenceUpdate?: boolean;
  /** Category context conditions market-risk selection in the system prompt. */
  tiers: GenerationTier[];
  /**
   * Which market-risk calibration to prompt with. Defaults to "margin", the
   * production rule. The harness (scripts/compare-market-calibration.ts) passes
   * "tiered" or "off" to render the earlier prompts against the same evidence.
   */
  riskCalibration?: RiskCalibrationMode | boolean;
  /**
   * How many market calls to ask for. Defaults to "single", which is what
   * production generation uses. Only the same-game-double research harness
   * (scripts/measure-market-breadth.ts) passes "multi" — see MarketBreadth.
   */
  marketBreadth?: MarketBreadth;
  /**
   * A real, quoted European Handicap line. When present the market is FIXED to
   * EUROPEAN_HANDICAP on that line and the model's only job is to choose which
   * of the three outcomes it backs. Structural, not advisory: the line is also
   * re-applied server-side after parsing (src/lib/ai/generate.ts), so a model
   * that echoes a different number cannot get one persisted.
   */
  handicapLine?: {
    line: number;
    quotes: { value: string; label: string; median: number; impliedPercent: number; bookmakers: number }[];
  };
  /**
   * The dedicated Goals pass (src/lib/goalsGeneration.ts). Fixes the market to
   * total goals OVER on line 1.5 or 2.5, and makes 1.5 a first-class choice —
   * the base prompt's only O/U example is 2.5, which is why ordinary
   * generation has produced one public Over 1.5 single ever. Absent, the
   * prompt is byte-identical to ordinary generation's. Enforced again after
   * parsing (pickGoalsDraft in src/lib/ai/generate.ts): a prompt is guidance,
   * not a guarantee.
   */
  goalsOnly?: boolean;
  /**
   * The dedicated VIP/PREMIUM pass: a different, lower-risk selection than the
   * picks already on the fixture. See lowerRiskPickBlock. Absent, the prompt is
   * byte-identical to ordinary generation's.
   */
  lowerRisk?: { avoidPicks: readonly string[] };
  /**
   * The SHORT-PRICE RULE section (src/lib/shortPriceGuard.ts): a heavy
   * favourite's Double Chance is not worth tipping, so back the win when the
   * evidence supports it. Empty or absent, the prompt is unchanged.
   */
  shortPriceBlock?: string;
  /** Generated under the VIP calibration route or by the dedicated paid pass: uses paidRouteProviderChain. */
  paidRoute?: boolean;
  /**
   * Market selection (src/lib/marketSelection.ts). "shadow" and "on" ask the
   * same call for independently reasoned alternatives (no extra request);
   * absent or "off": the prompt is byte-identical to before.
   */
  marketSelection?: "shadow" | "on";
  /**
   * FREE_TIER_NEUTRAL_BANDS=on: the free (GENIUS) tier gets the margin bands
   * as written, without the cautious tier's "choose the more hedged band on a
   * boundary". Every routine free fixture is prompted as GENIUS, so that rule
   * applied to all of them. VIP/PREMIUM keep their caution. Its effect cannot
   * be measured offline; trial it with the monitoring page.
   */
  freeTierNeutral?: boolean;
};

/**
 * The model call and its checks. The prompt itself is built by
 * buildPredictionRequest, so a harness can send the exact production prompt
 * to another model (scripts/compare-models.ts).
 */
export async function generatePredictionForFixture(input: PredictionRequestInput): Promise<AIPredictionResult> {
  const d = input.digest;
  const request = buildPredictionRequest(input);
  const label = request.label;

  const result = await completeWithFallback(request, parsePredictionOutput, input.paidRoute ? paidRouteProviderChain() : PROVIDER_CHAIN);
  return checkPredictionOutput(d, label, result);
}

/** The system + user prompt production generation sends for one fixture. Pure. */
export function buildPredictionRequest(input: PredictionRequestInput): CompletionRequest {
  // No eager key check here, deliberately. This function predates the provider
  // chain and used to guard on GEMINI_API_KEY directly — which silently defeated
  // the whole point of the fallback: a missing or revoked Gemini key threw
  // before Groq was ever consulted, exactly when failing over matters most.
  // Configuration is now the chain's business (AIProvider.isConfigured), and
  // completeWithFallback raises a clear error when NOTHING is configured.

  const isRewrite = !!input.previousDraft;

  // A rewrite without direction must still produce a genuinely new analysis,
  // not a paraphrase. Two things force that: the previous draft is shown with
  // an explicit instruction not to restate it, and temperature is raised below.
  // Showing the old draft matters more than temperature — at default sampling
  // the same prompt over the same context reliably returns near-identical text.
  const revisionBlock = isRewrite
    ? `
This is a REVISION of an earlier draft for the same fixture, using the same
underlying data. The previous draft was:

Pick: ${input.previousDraft?.pick ?? "(none)"} at ${input.previousDraft?.confidence ?? "?"}% confidence
Preview: ${input.previousDraft?.matchPreview ?? "(none)"}
Reasoning: ${input.previousDraft?.reasoning ?? "(none)"}

Produce a genuinely different analysis: re-examine the evidence, take a
different angle, and do not restate the sentences above. You may keep the same
pick if the data still supports it, but the preview and reasoning must be newly
written, and reconsider whether the confidence level is right. The reader never
sees the earlier text: do not refer to it, compare against it, or call this a
revision, rewrite or new version.
`
    : "";

  // The editor's direction steers the analysis; it is never narrated to the
  // reader (it used to say "address it directly and visibly", which invited
  // "As requested, ..." and "the reviewer noted ..." into published prose).
  const directive = input.directive && (input.directive.market || input.directive.instruction?.trim()) ? input.directive : null;
  const directionBlock = !directive && input.reviewerNote?.trim()
    ? reviewerDirectionBlock(input.reviewerNote.trim())
    : "";
  const directiveBlock = directive ? mandatoryDirectionBlock(directive.instruction ?? null, directive.market) : "";
  const updateBlock = isRewrite && input.evidenceUpdate ? evidenceUpdateBlock() : "";

  const d = input.digest;

  // Compact, NOT pretty-printed. Indentation alone roughly doubled the payload
  // (a live mid-season fixture measured 253KB pretty vs 155KB compact before
  // trimming), and buys the model nothing — it is not reading it as a document.
  // Handicap is offered ONLY with a sourced line, and the line is stated as a
  // fact about the market rather than a choice. AUTO_MARKET_TYPES deliberately
  // excludes EUROPEAN_HANDICAP so the model can never reach for it unprompted;
  // this block is the only route to it.
  const hc = input.handicapLine;
  const signedLine = hc ? `${hc.line > 0 ? "+" : ""}${hc.line}` : "";
  const handicapBlock = hc
    ? `
HANDICAP CONSTRAINT — READ BEFORE CHOOSING.

This fixture is being analysed for the European Handicap market on ONE fixed
line: ${signedLine} goals applied to ${d.fixture.home} (the home team). That line is not
yours to choose. It was read from live bookmaker prices before you were called,
and it is the only line quoted deeply enough to be usable. Do not propose a
different line, do not adjust it, and do not mention choosing it.

Settlement applies the line to the home score and then reads the result as a
normal 1X2: ${d.fixture.home}'s goals ${signedLine}, compared against ${d.fixture.away}'s goals.
A level adjusted score is a DRAW — it is one of the three outcomes you may
back, not a refund.

The market currently prices the three outcomes (median across bookmakers):
${hc.quotes.map((q) => `  - ${q.value} ("${q.label}"): ${q.median} — implied ${q.impliedPercent}%, ${q.bookmakers} bookmakers`).join("\n")}

Your job is to decide which of HOME, DRAW or AWAY the evidence supports on this
line, and to justify it from the evidence rather than from the prices above.
Return selection as {"value": "HOME" | "DRAW" | "AWAY", "line": ${hc.line}}.
`
    : "";
  const goalsBlock = input.goalsOnly && !hc ? goalsMarketBlock() : input.lowerRisk && !hc ? lowerRiskPickBlock(input.lowerRisk.avoidPicks) : "";
  const marketInstruction = hc
    ? `Return JSON only. marketType must be exactly "EUROPEAN_HANDICAP", with the selection shape given in the handicap constraint above.`
    : input.goalsOnly
      ? GOALS_MARKET_INSTRUCTION
      : `Return JSON only. marketType must be one of: ${AUTO_MARKET_TYPES.join(", ")}.`;

  const userPrompt = `Analyse this fixture and return JSON only.

Fixture:
- ${d.fixture.home} (home) vs ${d.fixture.away} (away)
- League: ${d.fixture.league}
- Kickoff: ${d.fixture.kickoff}

Evidence digest (JSON):
${JSON.stringify(d)}
${revisionBlock}${updateBlock}${directionBlock}
${handicapBlock}${goalsBlock}${!hc && !input.goalsOnly ? (input.shortPriceBlock ?? "") : ""}
${marketInstruction}${directiveBlock}`;

  const label = `${d.fixture.home} vs ${d.fixture.away}`;
  return {
    system: buildSystemPrompt(input.tiers, input.riskCalibration ?? "margin", input.marketBreadth ?? "single",
      { freeTierNeutral: !!input.freeTierNeutral }) + (input.marketSelection ? alternativesBlock() : ""),
    user: userPrompt,
    label,
    // Raised only for rewrites. First-pass generation stays on the model
    // default, where consistency is what's wanted; a rewrite is explicitly a
    // request for a different take, so the extra variance is the point.
    ...(isRewrite ? { temperature: 1.0 } : {}),
  };
}

/** The post-call checks every draft goes through, whichever model wrote it. */
export function checkPredictionOutput(d: MatchDigest, label: string, result: AIPredictionResult): AIPredictionResult {
  // Shared by first-pass generation and draft rewrites, regardless of provider.
  // The unsupported SENTENCE is removed (a contradicted H2H figure, an
  // unnamed manager, knockout wording off-stage) rather than the draft
  // rejected: the call is already paid for, and a rejection used to be
  // retried — and paid — up to three more times for the same fixture.
  // A pick whose whole argument was unsupported is still rejected.
  const cleaned = stripUnsupportedClaims(d, result.output);
  if (cleaned.emptied) {
    // usage/model ride on the error so the caller can still record the spend.
    throw Object.assign(new Error(`Unsupported claim left a pick without reasoning: ${cleaned.removed.join(" | ").slice(0, 300)}`), {
      name: "EvidenceClaimError",
      usage: result.usage,
      model: result.model,
    });
  }
  if (cleaned.removed.length) console.warn(`[ai] ${label}: removed ${cleaned.removed.length} unsupported sentence(s)`);
  // Reader clarity (src/lib/ai/readerClarity.ts): surnames instead of
  // initials, no caveats about the information, no commentary on a market
  // that is not the pick, and no double-chance pick whose text argues for a
  // different pairing.
  const clear = applyReaderClarity(cleaned.output, { home: d.fixture.home, away: d.fixture.away, evidenceText: JSON.stringify(d) });
  if (clear.emptied) {
    throw Object.assign(new Error(`Reasoning did not match its pick: ${clear.removed.join(" | ").slice(0, 300) || "the text argues for a different selection"}`), {
      name: "PickConsistencyError",
      usage: result.usage,
      model: result.model,
    });
  }
  if (clear.removed.length || clear.dropped.length) console.warn(`[ai] ${label}: reader clarity removed ${clear.removed.length} sentence(s), dropped ${clear.dropped.length} pick(s) arguing a different selection`);
  // Narrative lint (src/lib/ai/narrativeLint.ts): fact -> meaning -> risk ->
  // verdict, no stat dump. Local and deterministic; it removes dump/stock
  // sentences only when enough prose remains and NEVER rejects or retries —
  // a retry would cost a second model call for a style fault.
  const linted = applyNarrativeLint(clear.output);
  if (linted.removed.length) console.warn(`[ai] ${label}: narrative lint removed ${linted.removed.length} stat-dump/stock sentence(s)`);
  const first = linted.output.predictions?.[0];
  const issues = narrativeIssues({
    matchPreview: linted.output.matchPreview,
    reasoning: first?.reasoning,
    evidenceText: JSON.stringify(d),
    verdictWords: first ? verdictKeywords(String(first.marketType ?? ""), first.selection, d.fixture.home, d.fixture.away) : [],
  });
  if (issues.length) console.warn(`[ai] ${label}: narrative lint ${issues.map((i) => `${i.code} (${i.field})`).join(", ")}`);
  // The correct-score companion passes the same certainty and house-voice
  // scans as the primary reasoning, and must still agree with the primary
  // that survived the passes above. A failure drops the companion alone:
  // it is a secondary reading, and losing the primary pick over it would
  // throw away a paid-for analysis for a scoreline.
  let output = linted.output;
  if (output.correctScore) {
    const primary = output.predictions?.[0];
    const usable = primary ? usableCorrectScore(output.correctScore, [primary]) : null;
    const scan = { reasoning: output.correctScore.reasoning };
    const violations = usable
      ? [...scanDraftForCertainty(scan), ...scanDraftForInternalTerminology(scan)]
      : [];
    if (!usable || violations.length) {
      console.warn(`[ai] ${label}: correct-score companion dropped (${usable ? "prose scan" : "malformed or contradicts the primary pick"})`);
      output = { ...output, correctScore: null };
    } else {
      output = { ...output, correctScore: usable };
    }
  }
  return { ...result, output };
}

/**
 * Strip accidental code fences and parse. Fences appear despite both providers
 * being asked for JSON natively, so this stays in the shared path rather than
 * per provider.
 */
export function parsePredictionOutput(text: string): AIPredictionOutput {
  const cleaned = text.replace(/^```json\s*|^```\s*|```$/gim, "").trim();
  const output = JSON.parse(cleaned) as AIPredictionOutput;
  // The companion is validated here, at the boundary: malformed, dishonestly
  // confident, or contradicting the primary pick / over-under call means it
  // is dropped. It never makes the whole answer unparseable — the primary
  // pick stands exactly as it would have without the extra field.
  const primary = Array.isArray(output.predictions) ? output.predictions[0] : undefined;
  output.correctScore = primary ? usableCorrectScore(output.correctScore, [primary]) : null;
  return output;
}

/**
 * Walk the provider chain until one returns output that parses.
 *
 * Separated from prompt construction so the fallback behaviour can be exercised
 * with injected providers (scripts/check-providers.ts) rather than only against
 * a live outage — the branch that matters most here is the one that is hardest
 * to reproduce on demand.
 *
 * Unconfigured providers are skipped, not attempted: a missing GROQ_API_KEY
 * means "no fallback available", which must not itself become a failure.
 */
export async function completeWithFallback<T>(
  request: CompletionRequest,
  parse: (text: string) => T,
  providers: AIProvider[],
): Promise<{ output: T; usage: AIUsage; model: string }> {
  const attempts: Array<{ provider: string; error: string }> = [];

  for (const provider of providers) {
    if (!provider.isConfigured()) continue;

    try {
      await beforeExperimentalModel(provider.name, Buffer.byteLength(request.system + request.user, "utf8"));
      const res = await provider.complete(request);

      let output: T;
      try {
        output = parse(res.text);
      } catch {
        // Unparseable output is a provider-quality problem, not a bad request,
        // so it fails over like any other provider failure rather than ending
        // the run — the fallback may well return valid JSON for this prompt.
        // Worded to match shouldFailOver's 5xx-free transient set explicitly.
        throw Object.assign(new Error(`${provider.name} returned non-JSON output: ${res.text.slice(0, 200)}`), {
          name: "NonJsonOutputError",
        });
      }

      if (attempts.length > 0) {
        console.warn(`[ai] ${request.label}: answered by fallback ${res.model} after ${attempts.map((a) => a.provider).join(", ")} failed`);
      }
      return { output, usage: res.usage, model: res.model };
    } catch (err: any) {
      const message = err?.message ?? String(err);
      attempts.push({ provider: provider.name, error: message });

      if (!shouldFailOver(err)) throw err;
      console.warn(`[ai] ${request.label}: ${provider.name} failed (${message.slice(0, 160)}) — trying next provider`);
    }
  }

  if (attempts.length === 0) {
    throw new Error("No AI provider is configured — set ANTHROPIC_API_KEY (optionally GEMINI_API_KEY, OPENAI_API_KEY, GROQ_API_KEY for fallbacks)");
  }
  throw new AllProvidersFailedError(attempts);
}
