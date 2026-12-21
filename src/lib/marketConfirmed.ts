import type { MarketType, Selection } from "@/lib/markets";
import { toBookmakerSelection, type FixtureOdds, type TrimmedMarket, type OddsSelection } from "@/lib/odds";
import { calibratedPaidConfidence } from "@/lib/paidConfidenceCalibration";

/**
 * Market-Confirmed picks: model conviction that the betting market independently agrees with.
 *
 * DELIBERATELY SEPARATE FROM BET OF THE DAY. That gate looks for a PRICE BAND
 * — 2.20 to 4.50 — and a model edge OVER the market of at least 10pp. This one
 * wants the opposite on both counts: no price band at all, and model and market
 * as close together as possible. Reusing qualifiesForBetOfDay, MIN_ODDS/MAX_ODDS
 * or MIN_VALUE_EDGE_PP here would import an inverted intent, so this file
 * carries its own constants even where a number happens to coincide.
 *
 * THE VIG. A bookmaker's prices do not sum to 1. Three prices of 2.00 imply
 * 150%, and the extra 50pp is the margin, not belief. Taking 1/price as a
 * probability therefore OVERSTATES every outcome, and would let picks through
 * a 75% bar that the market prices nearer 68%. Every probability here is
 * normalised within its own market so the book's own overround is divided out.
 */

/** Model must be at least this confident before the market is even consulted. */
export const MC_MIN_MODEL_CONFIDENCE = 75;

/** De-vigged market probability must independently reach the same bar. */
export const MC_MIN_MARKET_PROBABILITY = 75;

/**
 * Maximum absolute distance between model and market, in percentage points.
 *
 * Absolute, not signed: a model 20pp ABOVE the market is not "value" here, it
 * is disagreement, and disagreement is the one thing this pipeline exists to
 * exclude. That is the precise inversion of MIN_VALUE_EDGE_PP.
 */
export const MC_MAX_GAP_PP = 10;

/** Distinct bookmakers that must quote the exact selection. Its own constant, not Bet of the Day's. */
export const MC_MIN_BOOKMAKERS = 5;

/** A quote older than this is not evidence of the current market. */
export const MC_MAX_QUOTE_AGE_MS = 2 * 60 * 60 * 1000;

/**
 * Markets this pipeline can evaluate.
 *
 * CORRECT_SCORE and WIN_EITHER_HALF are excluded because odds.ts stores no
 * comparable bookmaker market for them — there is nothing to normalise against,
 * and a gate that cannot see the market cannot confirm anything. SAME_GAME_DOUBLE
 * is excluded because it is composed of other rows rather than priced directly.
 */
export const MC_ELIGIBLE_MARKET_TYPES = ["MATCH_WINNER", "DOUBLE_CHANCE", "OVER_UNDER", "BTTS", "DRAW_NO_BET"] as const;
export type MarketConfirmedMarketType = (typeof MC_ELIGIBLE_MARKET_TYPES)[number];

export function isEligibleMarketType(marketType: string): marketType is MarketConfirmedMarketType {
  return (MC_ELIGIBLE_MARKET_TYPES as readonly string[]).includes(marketType);
}

export type MarketConfirmedRejection =
  | "INELIGIBLE_MARKET"
  | "NO_ODDS"
  | "STALE_QUOTE"
  | "UNMAPPED_SELECTION"
  | "MARKET_NOT_QUOTED"
  | "THIN_COVERAGE"
  | "MODEL_BELOW_FLOOR"
  | "MARKET_BELOW_FLOOR"
  | "GAP_TOO_WIDE";

export type MarketConfirmedVerdict = {
  confirmed: boolean;
  reason?: MarketConfirmedRejection;
  detail?: string;
  /** The model's own raw confidence, echoed so callers can display both sides. */
  modelProbability: number;
  /**
   * Raw confidence on the Gemini reference scale (paidConfidenceCalibration.ts):
   * the number the floor and the gap were actually judged on. Equals
   * modelProbability when no provider identity was supplied.
   */
  calibratedConfidence: number;
  /** De-vigged market probability for the exact selection, 0-100, or null if it could not be computed. */
  marketProbability: number | null;
  /** Absolute distance in percentage points, or null when the market side is missing. */
  gapPP: number | null;
  bookmakers: number | null;
  market: TrimmedMarket | null;
  value: string | null;
  quoteAgeMs: number | null;
};

/** Reciprocal of decimal odds — the raw, still-vigged implied probability. */
function reciprocal(price: number): number {
  return price > 1 ? 1 / price : 0;
}

/**
 * Normalises a set of mutually exclusive, collectively exhaustive selections
 * so their probabilities sum to 1, removing the book's overround.
 *
 * Returns null unless EVERY leg of the market is present: normalising Home and
 * Away without Draw would divide by a total that is missing a real outcome and
 * inflate both survivors.
 */
function devig(selections: OddsSelection[], required: string[]): Map<string, number> | null {
  const byValue = new Map(selections.map((s) => [s.value.trim().toLowerCase(), s]));
  const legs: Array<{ key: string; raw: number }> = [];
  for (const want of required) {
    const found = byValue.get(want.trim().toLowerCase());
    // Median, not best: `best` is by construction the most generous outlier on
    // the book, so a de-vig built from it would systematically overstate.
    if (!found || !(found.median > 1)) return null;
    legs.push({ key: want, raw: reciprocal(found.median) });
  }
  const total = legs.reduce((sum, l) => sum + l.raw, 0);
  if (!(total > 0)) return null;
  return new Map(legs.map((l) => [l.key, l.raw / total]));
}

function marketOf(odds: FixtureOdds, market: TrimmedMarket): OddsSelection[] | null {
  return odds.markets.find((m) => m.market === market)?.selections ?? null;
}

/** Over/Under labels pair by line — "Over 2.5" needs "Under 2.5", not any Under. */
function parseOverUnder(label: string): { direction: string; line: number } | null {
  const m = label.trim().toLowerCase().match(/^(over|under)\s+([0-9]+(?:\.[0-9]+)?)$/);
  return m ? { direction: m[1], line: Number(m[2]) } : null;
}

/**
 * De-vigged market probability for one bookmaker selection.
 *
 * Each market normalises within its own complete outcome set:
 *   Match Winner      Home / Draw / Away
 *   Both Teams Score  Yes / No
 *   Goals Over/Under  Over N / Under N, matched on the SAME line
 *   Double Chance     derived from de-vigged Match Winner, because a book's own
 *                     Double Chance prices carry a second, separate margin —
 *                     de-vigging them independently would give a different and
 *                     less reliable answer than the 1X2 market they are built
 *                     from. Coverage is still checked on the real Double Chance
 *                     line, so a derived probability never stands in for a
 *                     selection the books do not actually quote.
 */
export function devigProbability(
  odds: FixtureOdds,
  market: TrimmedMarket,
  value: string,
): { probability: number; bookmakers: number } | null {
  const wanted = value.trim().toLowerCase();

  if (market === "Match Winner") {
    const sels = marketOf(odds, "Match Winner");
    if (!sels) return null;
    const probs = devig(sels, ["Home", "Draw", "Away"]);
    const p = probs?.get(["Home", "Draw", "Away"].find((k) => k.toLowerCase() === wanted) ?? "");
    if (p == null) return null;
    const sel = sels.find((s) => s.value.trim().toLowerCase() === wanted);
    return sel ? { probability: p * 100, bookmakers: sel.bookmakers } : null;
  }

  if (market === "Both Teams Score") {
    const sels = marketOf(odds, "Both Teams Score");
    if (!sels) return null;
    const probs = devig(sels, ["Yes", "No"]);
    const p = probs?.get(["Yes", "No"].find((k) => k.toLowerCase() === wanted) ?? "");
    if (p == null) return null;
    const sel = sels.find((s) => s.value.trim().toLowerCase() === wanted);
    return sel ? { probability: p * 100, bookmakers: sel.bookmakers } : null;
  }

  if (market === "Goals Over/Under") {
    const sels = marketOf(odds, "Goals Over/Under");
    if (!sels) return null;
    const want = parseOverUnder(wanted);
    if (!want) return null;
    const opposite = want.direction === "over" ? "under" : "over";
    const mine = sels.find((s) => {
      const g = parseOverUnder(s.value);
      return g && g.direction === want.direction && g.line === want.line;
    });
    const theirs = sels.find((s) => {
      const g = parseOverUnder(s.value);
      return g && g.direction === opposite && g.line === want.line;
    });
    if (!mine || !theirs) return null;
    const probs = devig([mine, theirs], [mine.value, theirs.value]);
    const p = probs?.get(mine.value);
    return p == null ? null : { probability: p * 100, bookmakers: mine.bookmakers };
  }

  if (market === "Double Chance") {
    const mw = marketOf(odds, "Match Winner");
    if (!mw) return null;
    const probs = devig(mw, ["Home", "Draw", "Away"]);
    if (!probs) return null;
    const pairs: Record<string, [string, string]> = {
      "home/draw": ["Home", "Draw"],
      "away/draw": ["Away", "Draw"],
      // api-football's own label for the away side, as toBookmakerSelection writes it.
      "draw/away": ["Draw", "Away"],
      "home/away": ["Home", "Away"],
    };
    const pair = pairs[wanted];
    if (!pair) return null;
    const probability = ((probs.get(pair[0]) ?? 0) + (probs.get(pair[1]) ?? 0)) * 100;

    // Coverage comes from the REAL Double Chance line, not from the 1X2 market
    // the probability was derived from — the point of the cross-check is that
    // the books genuinely quote this selection.
    //
    // The two sides of a Double Chance label are matched in either order.
    // api-football writes the away side "Draw/Away" (1,512 of 1,531 cached
    // quotes, Oct-Nov 2026), while targeting (TARGETABLE_SELECTIONS) and the
    // European lane ask for "Away/Draw". An exact-label match returned null
    // for the away side, so away favourites were never targeted through
    // their double chance: 0 of 212 recorded dedicated targets in 30 days,
    // and 77 core fixtures with an away double chance at 75%+ were skipped.
    const sameSides = (a: string, b: string) => a.split("/").map((x) => x.trim()).sort().join("/") === b.split("/").map((x) => x.trim()).sort().join("/");
    const dc = marketOf(odds, "Double Chance");
    const sel = dc?.find((s) => sameSides(s.value.toLowerCase(), wanted));
    if (!sel) return null;
    return { probability, bookmakers: sel.bookmakers };
  }

  return null;
}

/**
 * The whole gate, as one pure function.
 *
 * Order matters: the cheapest and most disqualifying checks run first, and
 * every rejection names itself so a run can report WHY nothing qualified rather
 * than only that nothing did.
 */
export function evaluateMarketConfirmed(input: {
  marketType: MarketType | string;
  selection: Selection;
  /** The model's raw confidence, 0-100. */
  confidence: number;
  /**
   * Recorded model identity ("anthropic:claude-haiku-5-5") for provider
   * calibration of the floor/gap. Absent or unknown: raw confidence is judged
   * exactly as before.
   */
  model?: string | null;
  odds: FixtureOdds | null;
  /** When the odds were fetched — our own timestamp, not the book's. */
  fetchedAt: Date | string | null;
  now?: Date;
}): MarketConfirmedVerdict {
  const now = input.now ?? new Date();
  const calibrated = calibratedPaidConfidence(input.confidence, input.model);
  const base: MarketConfirmedVerdict = {
    confirmed: false,
    modelProbability: input.confidence,
    calibratedConfidence: calibrated,
    marketProbability: null,
    gapPP: null,
    bookmakers: null,
    market: null,
    value: null,
    quoteAgeMs: null,
  };

  if (!isEligibleMarketType(String(input.marketType))) {
    return { ...base, reason: "INELIGIBLE_MARKET", detail: `${input.marketType} has no comparable bookmaker market` };
  }

  if (calibrated < MC_MIN_MODEL_CONFIDENCE) {
    return { ...base, reason: "MODEL_BELOW_FLOOR", detail: `${calibrated}% calibrated (${input.confidence}% raw) < ${MC_MIN_MODEL_CONFIDENCE}%` };
  }

  if (!input.odds) return { ...base, reason: "NO_ODDS", detail: "no cached odds for this fixture" };

  const fetchedAt = input.fetchedAt ? new Date(input.fetchedAt) : null;
  if (!fetchedAt || Number.isNaN(fetchedAt.getTime())) {
    return { ...base, reason: "STALE_QUOTE", detail: "no fetch timestamp on the cached odds" };
  }
  const quoteAgeMs = now.getTime() - fetchedAt.getTime();
  if (quoteAgeMs > MC_MAX_QUOTE_AGE_MS) {
    return { ...base, reason: "STALE_QUOTE", quoteAgeMs, detail: `quote is ${Math.round(quoteAgeMs / 60000)}m old` };
  }

  // Draw No Bet has no stored market of its own, but it needs none: with the
  // stake returned on a draw, its fair probability is the side's share of the
  // non-draw outcomes in the de-vigged 1X2 — exactly how a book prices it.
  if (input.marketType === "DRAW_NO_BET") {
    const side = (input.selection as { value?: string } | null)?.value;
    const value = side === "HOME" ? "Home" : side === "AWAY" ? "Away" : null;
    if (!value) return { ...base, quoteAgeMs, reason: "UNMAPPED_SELECTION", detail: "draw no bet needs HOME or AWAY" };
    const devigged = drawNoBetProbability(input.odds, value);
    if (!devigged) {
      return {
        ...base, quoteAgeMs, market: "Match Winner", value: `${value} (draw no bet)`,
        reason: "MARKET_NOT_QUOTED", detail: "Match Winner not fully quoted",
      };
    }
    return judge(calibrated, devigged, base, quoteAgeMs, "Match Winner", `${value} (draw no bet)`);
  }

  const mapped = toBookmakerSelection(input.marketType as MarketType, input.selection);
  if (!mapped) {
    return { ...base, quoteAgeMs, reason: "UNMAPPED_SELECTION", detail: "selection has no headline-market equivalent" };
  }

  const devigged = devigProbability(input.odds, mapped.market, mapped.value);
  if (!devigged) {
    return {
      ...base, quoteAgeMs, market: mapped.market, value: mapped.value,
      reason: "MARKET_NOT_QUOTED", detail: `${mapped.market} / ${mapped.value} not fully quoted`,
    };
  }

  return judge(calibrated, devigged, base, quoteAgeMs, mapped.market, mapped.value);
}

/** The checks every market shares once its de-vigged probability is known: books, market floor, gap. */
function judge(
  confidence: number,
  devigged: { probability: number; bookmakers: number },
  base: MarketConfirmedVerdict,
  quoteAgeMs: number,
  market: TrimmedMarket,
  value: string,
): MarketConfirmedVerdict {
  const marketProbability = devigged.probability;
  const gapPP = Math.abs(confidence - marketProbability);
  const detailed: MarketConfirmedVerdict = {
    ...base,
    quoteAgeMs,
    market,
    value,
    marketProbability,
    gapPP,
    bookmakers: devigged.bookmakers,
  };

  if (devigged.bookmakers < MC_MIN_BOOKMAKERS) {
    return { ...detailed, reason: "THIN_COVERAGE", detail: `${devigged.bookmakers} bookmakers < ${MC_MIN_BOOKMAKERS}` };
  }
  if (marketProbability < MC_MIN_MARKET_PROBABILITY) {
    return { ...detailed, reason: "MARKET_BELOW_FLOOR", detail: `${marketProbability.toFixed(1)}% < ${MC_MIN_MARKET_PROBABILITY}%` };
  }
  if (gapPP > MC_MAX_GAP_PP) {
    return { ...detailed, reason: "GAP_TOO_WIDE", detail: `${gapPP.toFixed(1)}pp > ${MC_MAX_GAP_PP}pp` };
  }

  return { ...detailed, confirmed: true };
}

/**
 * Draw No Bet, derived from the de-vigged Match Winner market: the side's
 * share of the two non-draw outcomes. Coverage is the side's own 1X2 depth.
 */
export function drawNoBetProbability(odds: FixtureOdds, value: "Home" | "Away"): { probability: number; bookmakers: number } | null {
  const sels = marketOf(odds, "Match Winner");
  if (!sels) return null;
  const probs = devig(sels, ["Home", "Draw", "Away"]);
  if (!probs) return null;
  const home = probs.get("Home") ?? 0;
  const away = probs.get("Away") ?? 0;
  if (!(home + away > 0)) return null;
  const sel = sels.find((s) => s.value.trim().toLowerCase() === value.toLowerCase());
  if (!sel) return null;
  return { probability: ((value === "Home" ? home : away) / (home + away)) * 100, bookmakers: sel.bookmakers };
}

/**
 * The selections targeting is allowed to judge a fixture on.
 *
 * NARROW ON PURPOSE, and the narrowness was earned the hard way. The first
 * version of this scanned every quoted selection and took the highest de-vigged
 * probability. On a real run it returned "Over 0.5 Goals" at 92.7% and
 * "Under 5.5 Goals" at 91.2% as its top candidates — numbers that are perfectly
 * accurate and say nothing whatever about the fixture. It is the same trap
 * HEADLINE_MARKETS already documents from the other direction: a rule that
 * maximises over the full market list picks "Over 6.5 @ 80.0" every single day.
 *
 * What targeting actually wants is LOPSIDEDNESS — evidence that one side is
 * much stronger — because that is the property the margin calibration responds
 * to and the property that produced a 56.3% gate pass rate on MATCH_WINNER.
 * Only three selection shapes carry it:
 *
 *   Match Winner  Home / Away   (Draw excluded: a high draw price is not a
 *                               strong side, and no tip is "the draw is likely"
 *                               at 75%+)
 *   Double Chance Home/Draw, Away/Draw
 *                               (Home/Away excluded: "not the draw" is a
 *                               low-draw signal, not a strong-side one — it
 *                               surfaced Barcelona v Racing at 93.6% purely
 *                               because a draw was improbable)
 *
 * Goals markets are excluded from TARGETING entirely. They remain fully
 * eligible at the GATE: if the model, looking at a fixture selected for its
 * lopsidedness, reasons its way to an Over 2.5, that pick is judged on its
 * merits. This list governs only which fixtures are worth a look.
 */
const TARGETABLE_SELECTIONS: ReadonlyArray<{ market: TrimmedMarket; value: string }> = [
  { market: "Match Winner", value: "Home" },
  { market: "Match Winner", value: "Away" },
  { market: "Double Chance", value: "Home/Draw" },
  { market: "Double Chance", value: "Away/Draw" },
];

/**
 * How one-sided the market says this fixture is, or null if it will not say.
 *
 * Reads the market WITHOUT any model draft, which is what makes market-first
 * targeting possible: a fixture can be judged worth a paid-tier attempt before
 * anything has been generated for it, the same inversion affordsBetOfDayPrice
 * performs for the price band.
 *
 * Returns the strongest qualifying signal, subject to MC_MIN_BOOKMAKERS.
 */
export function lopsidednessSignal(odds: FixtureOdds | null): {
  probability: number;
  market: TrimmedMarket;
  value: string;
  bookmakers: number;
} | null {
  if (!odds?.markets) return null;

  let best: { probability: number; market: TrimmedMarket; value: string; bookmakers: number } | null = null;
  for (const want of TARGETABLE_SELECTIONS) {
    const devigged = devigProbability(odds, want.market, want.value);
    if (!devigged) continue;
    if (devigged.bookmakers < MC_MIN_BOOKMAKERS) continue;
    if (!best || devigged.probability > best.probability) {
      best = { probability: devigged.probability, market: want.market, value: want.value, bookmakers: devigged.bookmakers };
    }
  }
  return best;
}

/**
 * The strongest SELLABLE selection the cached market quotes: the highest
 * de-vigged probability inside [floor, ceiling], over every market the paid
 * gate can confirm (match winner, double chance, every quoted goals line, BTTS,
 * and Draw No Bet derived from 1X2), each quoted by MC_MIN_BOOKMAKERS or more.
 *
 * WHY (owner decision, 30 Nov 2026). Paid targeting used lopsidednessSignal,
 * the strongest match-winner / double-chance side. Over 30 days that averaged
 * 90.6%, above the paid ceiling (~87%, a pick too short to sell), so the model
 * then had to find another market and most attempts failed. A fixture worth a
 * paid attempt is one with a selection the gate could actually sell.
 *
 * `strongest` is the strongest quoted selection at any price, so a caller can
 * tell "nothing reaches the floor" from "everything is too short to sell".
 */
export function sellableSignal(odds: FixtureOdds | null, floor: number, ceiling: number): {
  sellable: { probability: number; market: TrimmedMarket; value: string; bookmakers: number } | null;
  strongest: number | null;
} {
  if (!odds?.markets) return { sellable: null, strongest: null };
  const candidates: Array<{ market: TrimmedMarket; value: string; derivedDnb?: "Home" | "Away" }> = [...TARGETABLE_SELECTIONS];
  for (const sel of marketOf(odds, "Goals Over/Under") ?? []) if (parseOverUnder(sel.value)) candidates.push({ market: "Goals Over/Under", value: sel.value });
  candidates.push({ market: "Both Teams Score", value: "Yes" }, { market: "Both Teams Score", value: "No" });
  candidates.push({ market: "Match Winner", value: "Home (draw no bet)", derivedDnb: "Home" }, { market: "Match Winner", value: "Away (draw no bet)", derivedDnb: "Away" });
  let sellable: { probability: number; market: TrimmedMarket; value: string; bookmakers: number } | null = null;
  let strongest: number | null = null;
  for (const c of candidates) {
    const d = c.derivedDnb ? drawNoBetProbability(odds, c.derivedDnb) : devigProbability(odds, c.market, c.value);
    if (!d || d.bookmakers < MC_MIN_BOOKMAKERS) continue;
    if (strongest == null || d.probability > strongest) strongest = d.probability;
    if (d.probability >= floor && d.probability <= ceiling && (!sellable || d.probability > sellable.probability))
      sellable = { probability: d.probability, market: c.market, value: c.value, bookmakers: d.bookmakers };
  }
  return { sellable, strongest };
}

/**
 * Picks the single selection to keep when a fixture produces several passing ones.
 *
 * Highest min(model, market) first — the pick whose WEAKER side is strongest,
 * which is the conservative reading and the same instinct as the doubles
 * ceiling. Then the tightest agreement. Then id, so the choice is stable across
 * runs rather than depending on query order.
 */
export function compareMarketConfirmed<T extends { id: string; verdict: MarketConfirmedVerdict }>(a: T, b: T): number {
  const floorOf = (x: T) => Math.min(x.verdict.calibratedConfidence ?? x.verdict.modelProbability, x.verdict.marketProbability ?? 0);
  return (
    floorOf(b) - floorOf(a) ||
    (a.verdict.gapPP ?? Infinity) - (b.verdict.gapPP ?? Infinity) ||
    a.id.localeCompare(b.id)
  );
}
