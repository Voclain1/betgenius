/**
 * Re-ask the model for a fresh draft of an existing PENDING_REVIEW prediction,
 * reusing the football context stored on its AIJob.
 *
 * Deliberately makes ZERO API-Football calls: nothing here imports the
 * football client. A rewrite answers "write this differently", not "the data
 * changed" — so it costs one model call and no daily football quota.
 */
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { generatePredictionForFixture } from "@/lib/ai/analysis";
import { parseStoredContext, buildStoredContext } from "@/lib/ai/context";
import { setPredictionCategories } from "@/lib/predictions";
import { GOALS_GENERATED_PROVENANCE, GOALS_MIN_CONFIDENCE, pickGoalsDraft } from "@/lib/goalsGeneration";
import { isValidSelection, deriveMarketAndPick, deriveOverUnderText, type MarketType, type Selection } from "@/lib/markets";
import { buildAnalysis } from "@/lib/predictionAnalysis";
import { usableCorrectScore } from "@/lib/correctScoreCompanion";
import { resolveGenerationRisk } from "@/lib/ai/generationRisk";
import { proseViolations, describeProseViolations } from "@/lib/ai/proseGate";
import { oddsForRows } from "@/lib/reviewQueue";
import { betterMarketBlock, explainRanking, priceVerdict, rankDrafts } from "@/lib/marketPricePolicy";
import { parseNamedMarkets, sameDirectedMarket, validDirectedMarket, type DirectedMarket } from "@/lib/directedMarkets";
import { automaticOddsFailure } from "@/lib/autoOddsFloor";
import { isUnpayableDoubleChance } from "@/lib/shortPriceGuard";
import { farAboveMarket } from "@/lib/marketSanity";

/** A superseded draft, appended to Prediction.previousDrafts. */
export type ArchivedDraft = {
  matchPreview: string | null;
  reasoning: string;
  market: string;
  pick: string;
  marketType: string;
  selection: unknown;
  confidence: number;
  odds: number | null;
  ouLine: number | null;
  ouDirection: string | null;
  replacedAt: string;
  requestedById: string;
  reviewerNote: string | null;
};

export class RewriteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/**
 * "rewrite": same task as ever, new wording (the market may still move if the
 * model's evidence says so). "repick": the current pick is not good enough (too
 * short a price, weak evidence, or the admin simply does not like it), so ask for
 * 2-3 independently reasoned markets, tell the model what was ruled out and the
 * real prices on file, and keep the first one that clears the price rules.
 */
export type RewriteMode = "rewrite" | "repick";

export async function rewritePrediction(opts: {
  predictionId: string; reviewerNote?: string | null; requestedById: string; mode?: RewriteMode;
  /** An ordered market: the pick MUST be this one. Enforced after the model answers (see below). */
  market?: DirectedMarket | null;
}) {
  const { predictionId, requestedById } = opts;
  const mode: RewriteMode = opts.mode ?? "rewrite";
  const reviewerNote = opts.reviewerNote?.trim() || null;

  const prediction = await prisma.prediction.findUnique({
    where: { id: predictionId },
    include: { aiJob: true, categories: true },
  });
  if (!prediction) throw new RewriteError("Prediction not found", 404);

  // Rewrites are a review-stage tool. Allowing them on an APPROVED or PUBLISHED
  // row would silently change copy readers may already have seen, with no
  // re-approval step — approve/archive stay the exits from this state.
  if (prediction.status !== "PENDING_REVIEW") {
    throw new RewriteError(`Only PENDING_REVIEW predictions can be rewritten (this one is ${prediction.status})`, 409);
  }

  // Handles both v1 (raw payloads, upgraded on read) and v2 (digest) rows —
  // see src/lib/ai/context.ts.
  const digest = parseStoredContext(prediction.aiJob?.context);
  if (!digest) {
    throw new RewriteError(
      "This prediction has no stored football context — it was created before contexts were saved. Rewriting it would need a fresh API-Football fetch, so regenerate it from the generation panel instead.",
      409,
    );
  }

  const startedAt = Date.now();
  const riskRoute = resolveGenerationRisk(
    prediction.categories.map((c) => c.category),
    prediction.leagueApiId,
  );
  // A Goals-pass row stays a Goals pick through a rewrite: same fixed market,
  // same post-parse enforcement. Otherwise a rewrite could turn a row filed
  // under GOALS alone into, say, BTTS — losing its only category.
  const goalsOnly = prediction.provenance === GOALS_GENERATED_PROVENANCE;
  // An ordered market is only meaningful for an ordinary pick: a Goals row is
  // one fixed market. It always means "rewrite this as that pick", never a re-pick.
  if (opts.market && goalsOnly) throw new RewriteError("This pick is a fixed Goals market; its market cannot be changed here.", 409);
  if (opts.market && !validDirectedMarket(opts.market)) throw new RewriteError("That market is not one that can be ordered.", 400);
  const home = prediction.homeTeam ?? "Home";
  const away = prediction.awayTeam ?? "Away";
  // Markets the administrator named in their own words ("City to win or City to
  // win either half or City to score two goals"). The new pick must be one of
  // them: enforced below exactly as a market chosen from the list is, and the
  // tier's lower-risk calibration is switched off so the model is not steered
  // back to a double chance or draw no bet nobody asked for.
  const named = !goalsOnly && !opts.market && reviewerNote ? parseNamedMarkets(reviewerNote, home, away) : [];
  const directedMarket: DirectedMarket | null = !goalsOnly && opts.market ? opts.market : named.length === 1 ? named[0] : null;
  const allowed: DirectedMarket[] = directedMarket ? [directedMarket] : named;
  const isAllowed = (d: { marketType: string; selection: unknown }) => allowed.some((m) => sameDirectedMarket(d, m));
  // Prices on file: for a re-pick, and to tell the reviewer what an ordered
  // market pays.
  const repick = mode === "repick" && !goalsOnly && !allowed.length;
  const odds = repick || allowed.length ? (await oddsForRows([prediction])).get(prediction.id) ?? null : null;
  const labelOf = (m: { marketType: string; selection: unknown }) =>
    deriveMarketAndPick(m.marketType as MarketType, m.selection as Selection, home, away, { market: "Other", pick: "" });
  const ruledOut = repick
    ? `\nTHE CURRENT PICK WAS RULED OUT BY THE REVIEWER: ${prediction.market}: ${prediction.pick} (${priceVerdict(odds, prediction.marketType, prediction.selection).label}). ` +
      `Do not return it again. Return 2 or 3 different markets, each supported by the evidence, strongest first.\n`
    : "";
  // The administrator's words are an ORDER (see mandatoryDirectionBlock), not
  // the advisory note a Goals row still gets.
  const ordered = !goalsOnly && (!!reviewerNote || !!directedMarket);
  const optionsLine = allowed.length > 1
    ? `THE PICK MUST BE ONE OF THESE MARKETS, AND NOTHING ELSE (no double chance, no draw no bet, no other market unless it is listed): ${allowed.map((m) => `${labelOf(m).pick} (marketType "${m.marketType}", selection ${JSON.stringify(m.selection)})`).join("; ")}. Choose the one the evidence supports best, return it first, and you may return the others listed as alternatives.`
    : "";
  const ask = (extraInstruction = "") => generatePredictionForFixture({
    digest,
    tiers: riskRoute.promptTiers,
    riskCalibration: allowed.length ? false : riskRoute.calibration !== "legacy",
    ...(repick ? { marketBreadth: "multi" as const, shortPriceBlock: ruledOut + betterMarketBlock(odds, home, away) } : {}),
    ...(goalsOnly ? { goalsOnly: true } : {}),
    ...(ordered
      ? { directive: { instruction: [reviewerNote, optionsLine, extraInstruction].filter(Boolean).join("\n"),
          ...(directedMarket ? { market: { label: `${labelOf(directedMarket).market}: ${labelOf(directedMarket).pick}`, marketType: directedMarket.marketType, selection: directedMarket.selection } } : {}) } }
      : { reviewerNote }),
    previousDraft: {
      matchPreview: prediction.matchPreview,
      reasoning: prediction.reasoning,
      pick: prediction.pick,
      confidence: prediction.confidence,
    },
  });
  let { output, usage, model } = await ask();
  let drafts = Array.isArray(output.predictions) ? output.predictions : [];
  // The ordered market is enforced here, not just asked for. If the model wrote
  // anything else, ask once more naming exactly what it got wrong; if it still
  // will not, say so rather than quietly writing a pick the administrator did
  // not order.
  if (allowed.length && !drafts.some(isAllowed)) {
    const again = await ask(directedMarket
      ? `Your previous answer did not use the fixed pick. The pick is ${labelOf(directedMarket).pick}, marketType "${directedMarket.marketType}". Return exactly that and nothing else.`
      : `Your previous answer used a market the administrator did not name. The pick must be one of: ${allowed.map((m) => labelOf(m).pick).join("; ")}. Return one of those and nothing else.`);
    const add = (x: number | null, y: number | null) => (x == null && y == null ? null : (x ?? 0) + (y ?? 0));
    usage = { promptTokens: add(usage.promptTokens, again.usage.promptTokens), outputTokens: add(usage.outputTokens, again.usage.outputTokens), totalTokens: add(usage.totalTokens, again.usage.totalTokens) };
    output = again.output; model = again.model;
    drafts = Array.isArray(output.predictions) ? output.predictions : [];
    if (!drafts.some(isAllowed)) {
      throw new RewriteError(`The model would not write ${allowed.map((m) => labelOf(m).pick).join(" or ")}. The draft is unchanged: try the instruction again, or edit the pick by hand.`, 422);
    }
  }
  // The same price rules generation applies, then a ranking by rules a reviewer
  // can read (rankDrafts), not the model's order: the strongest candidate whose
  // price clears wins. If none clears, the strongest is kept and flagged so the
  // reviewer sees it still needs attention rather than being told it is fixed.
  const clears = (p: (typeof drafts)[number]) =>
    !isUnpayableDoubleChance(odds, p.marketType, p.selection) && automaticOddsFailure(odds, p.marketType, p.selection) === null
    && !priceVerdict(odds, p.marketType, p.selection).blocksPublication && !farAboveMarket(odds, p);
  let why = "";
  let draft: (typeof drafts)[number] | undefined;
  if (goalsOnly) draft = pickGoalsDraft(drafts).pick ?? undefined;
  else if (allowed.length) draft = drafts.find(isAllowed);
  else if (repick) {
    const ranked = rankDrafts(odds, drafts);
    const best = ranked.find((r) => clears(r.draft)) ?? ranked[0];
    draft = best?.draft;
    if (best) why = explainRanking([best, ...ranked.filter((r) => r !== best)], (d) => labelOf(d).pick);
  } else draft = drafts[0];
  const priceCleared = !repick || (draft ? clears(draft) : false);
  const priceLabel = draft ? priceVerdict(odds ?? null, draft.marketType, draft.selection).label : null;
  if (!draft) {
    throw new RewriteError(
      goalsOnly
        ? `The rewrite returned no Over 1.5 / Over 2.5 pick at ${GOALS_MIN_CONFIDENCE}% or above; the draft is unchanged`
        : "The model returned no predictions in the rewrite",
      502,
    );
  }

  // The same prose gate first-pass generation applies (certainty language,
  // house terminology, narrated reviewer notes). Checked BEFORE anything is
  // archived or written, so a rejected rewrite leaves the draft untouched.
  // The companion moves with the draft it was written beside: re-checked
  // against the draft actually kept (a re-pick may keep a different market)
  // and dropped for a paid-only row. Its reasoning joins the prose gate.
  const paidOnlyRow = prediction.categories.length > 0
    && prediction.categories.every((c) => c.category === "VIP" || c.category === "PREMIUM");
  output.correctScore = paidOnlyRow ? null : usableCorrectScore(output.correctScore, [draft]);
  const violations = proseViolations({
    matchPreview: output.matchPreview,
    keyFactors: output.keyFactors,
    reasoning: [draft.reasoning, output.correctScore?.reasoning].filter(Boolean).join("\n\n"),
  });
  if (violations.length) {
    throw new RewriteError(
      `The new draft used wording that cannot be published (${describeProseViolations(violations)}); the draft is unchanged. Request the rewrite again.`,
      422,
    );
  }

  // Same defensive derivation as generate.ts: a malformed marketType/selection
  // falls back to OTHER (manual settlement) rather than persisting a
  // settlement field whose shape doesn't match its type.
  const validStructured = isValidSelection(draft.marketType, draft.selection);
  const marketType: MarketType = validStructured ? draft.marketType : "OTHER";
  const selection: Selection = validStructured ? draft.selection : null;
  const { market, pick } = deriveMarketAndPick(marketType, selection, prediction.homeTeam ?? undefined, prediction.awayTeam ?? undefined, {
    market: "Other",
    pick: "",
  });
  const validOU = typeof draft.overUnderLine === "number" && (draft.overUnderDirection === "OVER" || draft.overUnderDirection === "UNDER");
  const ouLine = validOU ? draft.overUnderLine : null;
  const ouDirection = validOU ? draft.overUnderDirection : null;

  // Archive the outgoing draft before overwriting. Append-only and oldest-first,
  // so the column reads as a history rather than needing a sort on display.
  const archived: ArchivedDraft = {
    matchPreview: prediction.matchPreview,
    reasoning: prediction.reasoning,
    market: prediction.market,
    pick: prediction.pick,
    marketType: prediction.marketType,
    selection: prediction.selection ?? null,
    confidence: prediction.confidence,
    odds: prediction.odds,
    ouLine: prediction.ouLine,
    ouDirection: prediction.ouDirection,
    replacedAt: new Date().toISOString(),
    requestedById,
    reviewerNote,
  };
  const history = Array.isArray(prediction.previousDrafts) ? (prediction.previousDrafts as unknown as ArchivedDraft[]) : [];

  // A new AIJob per round, carrying the same context forward so the next
  // rewrite still has evidence to work from, and recording this round's note.
  const job = await prisma.aIJob.create({
    data: {
      userId: requestedById,
      prompt: JSON.stringify({ rewriteOf: predictionId, reviewerNote, ...(allowed.length ? { directedMarket: { marketType: draft.marketType, selection: draft.selection } } : {}), ...(named.length ? { namedMarkets: named } : {}) }),
      model,
      rawOutput: JSON.stringify(output),
      status: "COMPLETED",
      contextComplete: prediction.contextComplete,
      promptTokens: usage.promptTokens,
      outputTokens: usage.outputTokens,
      durationMs: Date.now() - startedAt,
      // Carry the digest forward in the CURRENT format, so a v1 row that gets
      // rewritten stops being v1 rather than being re-upgraded on every round.
      context: buildStoredContext(digest) as unknown as Prisma.InputJsonValue,
      reviewerNote,
    },
  });

  const updated = await prisma.prediction.update({
    where: { id: predictionId },
    data: {
      matchPreview: output.matchPreview,
      reasoning: draft.reasoning,
      // Key factors are part of the draft being replaced, so they move with it.
      analysisJson: buildAnalysis(output) as unknown as Prisma.InputJsonValue,
      market,
      pick,
      marketType,
      selection: selection ?? undefined,
      manualSettlementOnly: marketType === "OTHER",
      confidence: Math.min(90, Math.max(0, Math.round(draft.confidence))),
      odds: null,
      ouLine,
      ouDirection,
      overUnder: deriveOverUnderText(ouLine, ouDirection),
      previousDrafts: [...history, archived] as any,
      rewriteRequestedById: requestedById,
      rewriteRequestedAt: new Date(),
      rewriteCount: { increment: 1 },
      aiJobId: job.id,
    },
    include: { categories: true },
  });

  // Editorial categories are untouched by a rewrite, but re-asserting them
  // keeps the primary `category` column in sync with categories[0] the way
  // generate.ts does, in case an earlier edit changed the set. A rewrite CAN
  // change the market, so this is also what adds or removes GOALS.
  await setPredictionCategories(predictionId, updated.categories.map((c) => c.category), updated);

  return { prediction: updated, job, archivedCount: history.length + 1, priceCleared, why, priceLabel };
}
