/**
 * One place that says what a pick's price means, shared by generation (the
 * "look for a better market" prompt) and the admin review queue (the verdict
 * shown beside every pick).
 *
 * The owner's rule: a selection quoted under MIN_USEFUL_ODDS (1.10) is almost
 * useless to a punter (a Coventry team Under 2.5 at ~1.03, a Double Chance at
 * 1.05), so it is never the pick when any better market exists. Between
 * MIN_USEFUL_ODDS and PREFERRED_ODDS it is acceptable only when nothing the
 * evidence supports pays more. The automatic publication floor
 * (AUTO_MIN_MEDIAN_ODDS, 1.12) is stricter than MIN_USEFUL_ODDS and is
 * unchanged: this module adds the "find a better market" behaviour and the
 * reviewer-facing verdict, it does not loosen any gate.
 *
 * Median prices, never the single best quote. Pure: no database.
 */
import { findSelection, toBookmakerSelection, type FixtureOdds } from "@/lib/odds";
import { devigProbability } from "@/lib/marketConfirmed";

export const MIN_USEFUL_ODDS = 1.1;
export const PREFERRED_ODDS = 1.2;
/** Bookmakers that must quote a selection before its price is treated as real. */
export const MIN_QUOTING_BOOKS = 3;

export type PriceStatus = "GOOD" | "LOW" | "TOO_SHORT" | "NO_PRICE";
export type PriceVerdict = {
  status: PriceStatus;
  median: number | null;
  books: number | null;
  /** Short reviewer-facing text, e.g. "1.03 · too short to be worth tipping". */
  label: string;
  /** True when the pick should not be published without a better market. */
  blocksPublication: boolean;
};

const fmt = (n: number) => n.toFixed(2);

/** The price verdict for one persisted or drafted pick. */
export function priceVerdict(odds: FixtureOdds | null, marketType: string, selection: unknown): PriceVerdict {
  if (marketType === "DRAW_NO_BET") {
    const side = (selection as { value?: string } | null)?.value;
    const h = odds ? devigProbability(odds, "Match Winner", "Home")?.probability : undefined;
    const a = odds ? devigProbability(odds, "Match Winner", "Away")?.probability : undefined;
    if (h != null && a != null && h + a > 0 && (side === "HOME" || side === "AWAY")) {
      const fair = (h + a) / (side === "HOME" ? h : a);
      return fair < MIN_USEFUL_ODDS
        ? { status: "TOO_SHORT", median: fair, books: null, blocksPublication: true, label: `about ${fmt(fair)} · too short to be worth tipping` }
        : { status: fair < PREFERRED_ODDS ? "LOW" : "GOOD", median: fair, books: null, blocksPublication: false, label: `about ${fmt(fair)} (derived from the match-winner prices)` };
    }
    return { status: "NO_PRICE", median: null, books: null, blocksPublication: false, label: "No price on file" };
  }
  const mapped = toBookmakerSelection(marketType, selection);
  const sel = mapped && odds ? findSelection(odds, mapped.market, mapped.value) : null;
  if (!sel || !Number.isFinite(sel.median)) {
    // A team total with no exact price still fails closed: the unpriced ones
    // are exactly the near-formalities (team Under 2.5 at ~1.03) this guard
    // exists for. With a real median it is judged like every other market.
    return marketType === "TEAM_TOTAL"
      ? { status: "NO_PRICE", median: null, books: null, blocksPublication: true,
          label: "Team total: no bookmaker price on file yet, so the real odds are unknown" }
      : { status: "NO_PRICE", median: null, books: null, blocksPublication: false, label: "No price on file" };
  }
  if (marketType === "TEAM_TOTAL" && sel.bookmakers < MIN_QUOTING_BOOKS) {
    return { status: "NO_PRICE", median: sel.median, books: sel.bookmakers, blocksPublication: true,
      label: `Team total: only ${sel.bookmakers} bookmaker${sel.bookmakers === 1 ? "" : "s"} quote this line, too thin to verify the price` };
  }
  const books = `${sel.bookmakers} bookmaker${sel.bookmakers === 1 ? "" : "s"}`;
  if (sel.median < MIN_USEFUL_ODDS) {
    return { status: "TOO_SHORT", median: sel.median, books: sel.bookmakers, blocksPublication: true,
      label: `${fmt(sel.median)} · too short to be worth tipping (${books})` };
  }
  return { status: sel.median < PREFERRED_ODDS ? "LOW" : "GOOD", median: sel.median, books: sel.bookmakers, blocksPublication: false,
    label: `${fmt(sel.median)} (${books})` };
}

export type PricedOption = { market: string; value: string; label: string; median: number; books: number };

function optionLabel(market: string, value: string, home: string, away: string): string {
  if (market === "Match Winner") return value === "Home" ? `${home} to win` : value === "Away" ? `${away} to win` : "Draw";
  if (market === "Double Chance") return value === "Home/Draw" ? `${home} or Draw` : value === "Draw/Away" ? `${away} or Draw` : `${home} or ${away} (no draw)`;
  if (market === "Both Teams Score") return `Both teams to score: ${value}`;
  if (market === "Total - Home") return `${home} ${value} goals`;
  if (market === "Total - Away") return `${away} ${value} goals`;
  return `${value} goals`;
}

/**
 * Every cached headline selection that clears MIN_USEFUL_ODDS with enough
 * bookmakers, highest price first. These are real quotes, not suggestions.
 */
export function pricedOptions(odds: FixtureOdds | null, home: string, away: string): PricedOption[] {
  if (!odds || !Array.isArray(odds.markets)) return [];
  const out: PricedOption[] = [];
  for (const m of odds.markets) {
    if (m.market === "Handicap Result" || m.market === "Asian Handicap") continue;
    for (const s of m.selections) {
      // Team Over 2.5 is retained only to de-vig Under 2.5; generation may
      // not produce it, so the menu must not offer it.
      if ((m.market === "Total - Home" || m.market === "Total - Away") && s.value.trim().toLowerCase() === "over 2.5") continue;
      if (!Number.isFinite(s.median) || s.median < MIN_USEFUL_ODDS || s.bookmakers < MIN_QUOTING_BOOKS) continue;
      out.push({ market: m.market, value: s.value, label: optionLabel(m.market, s.value, home, away), median: s.median, books: s.bookmakers });
    }
  }
  return out.sort((a, b) => b.median - a.median).slice(0, 24);
}

/**
 * Prompt section: the real priced menu and the rule for using it. Empty when
 * the fixture has no usable quote (generation then runs as it always did).
 */
export function betterMarketBlock(odds: FixtureOdds | null, home: string, away: string): string {
  const options = pricedOptions(odds, home, away);
  if (options.length === 0) return "";
  const lines = options.map((o) => `  - ${o.market}: ${o.label} — ${fmt(o.median)} (${o.books} bookmakers)`);
  return `
PRICE RULE — CHOOSE A MARKET THAT PAYS.

Real median bookmaker prices for this match (only selections at ${fmt(MIN_USEFUL_ODDS)} or above):
${lines.join("\n")}

A pick priced under ${fmt(MIN_USEFUL_ODDS)} is almost worthless to a punter and
must not be your pick unless nothing else is supported. Weigh EVERY market the
evidence supports — match winner, Double Chance, Draw No Bet, win either half,
match goals over/under, both teams to score, team totals — and prefer the supported selection with a real price (${fmt(PREFERRED_ODDS)} or
more). When the evidence backs a side at a short Double Chance price, check
whether it supports that side to WIN, or an Over line, before settling for the
Double Chance. Never choose a selection only because it pays more than the
evidence supports. A team total is allowed only when the menu above shows its
exact line clearing the floor; an unlisted team total cannot be verified and
must not be returned.
`;
}

// ── Choosing among candidate picks ─────────────────────────────────────────

/** Weight on the model's own confidence in the blended probability; the rest is the de-vigged market (same value and reason as marketSelection.ts). */
const MODEL_WEIGHT = 0.3;
/** A selection the market cannot corroborate (no de-vigged probability) has its stated confidence discounted by this factor. */
const UNVERIFIED_DISCOUNT = 0.85;
/** A published tip should be more likely than not on the blended view; below this a candidate is "weak". */
const MIN_BLENDED = 55;
/** Candidates whose blended probability is within this many points count as equally strong, and the better price wins. */
const STRENGTH_BAND = 3;

export type RankableDraft = { marketType: string; selection: unknown; confidence: number };
export type RankedDraft<T extends RankableDraft> = {
  draft: T;
  median: number | null;
  /** De-vigged market probability for this selection, 0-100, when the market quotes it. */
  fair: number | null;
  /** The model's confidence blended with the market (or discounted when the market cannot check it), 0-100. */
  blended: number;
  /** 0: priced at 1.20 or more. 1: priced 1.10 to 1.20. 2: no price to check. 3: too short or unpriceable, never a first choice. */
  tier: 0 | 1 | 2 | 3;
  weak: boolean;
  verdict: PriceVerdict;
};

function fairProbability(odds: FixtureOdds | null, marketType: string, selection: unknown): number | null {
  if (!odds) return null;
  if (marketType === "DRAW_NO_BET") {
    const side = (selection as { value?: string } | null)?.value;
    const h = devigProbability(odds, "Match Winner", "Home")?.probability;
    const a = devigProbability(odds, "Match Winner", "Away")?.probability;
    if (h == null || a == null || !(h + a > 0)) return null;
    return side === "HOME" ? (100 * h) / (h + a) : side === "AWAY" ? (100 * a) / (h + a) : null;
  }
  const mapped = toBookmakerSelection(marketType, selection);
  return mapped ? devigProbability(odds, mapped.market, mapped.value)?.probability ?? null : null;
}

/**
 * Order candidate picks best first, by rules a reviewer can read:
 *   1. Price tier: a real price of 1.20+ beats 1.10-1.20, beats no price to
 *      check, beats too-short (which is last and never a first choice).
 *   2. Within a tier, the strongest pick: the blended probability (the model's
 *      confidence weighed 30% against the de-vigged bookmaker probability, 70%),
 *      so a model that overstates a market cannot win on its own say-so.
 *   3. Picks within 3 points of each other count as equally strong; the better
 *      price wins that tie.
 * Candidates under 55% blended are "weak" and sort after every non-weak one.
 * Stable for exact ties, so the model's own order breaks them.
 */
export function rankDrafts<T extends RankableDraft>(odds: FixtureOdds | null, drafts: readonly T[]): RankedDraft<T>[] {
  const ranked = drafts.map((draft): RankedDraft<T> => {
    const verdict = priceVerdict(odds, draft.marketType, draft.selection);
    const fair = fairProbability(odds, draft.marketType, draft.selection);
    const conf = Number.isFinite(draft.confidence) ? draft.confidence : 0;
    const blended = fair != null ? MODEL_WEIGHT * conf + (1 - MODEL_WEIGHT) * fair : UNVERIFIED_DISCOUNT * conf;
    const tier: RankedDraft<T>["tier"] = verdict.blocksPublication || verdict.status === "TOO_SHORT" ? 3
      : verdict.status === "NO_PRICE" ? 2 : (verdict.median ?? 0) >= PREFERRED_ODDS ? 0 : 1;
    return { draft, median: verdict.median, fair, blended, tier, weak: blended < MIN_BLENDED, verdict };
  });
  return ranked
    .map((r, i) => ({ r, i }))
    .sort((a, b) =>
      Number(a.r.weak) - Number(b.r.weak) || a.r.tier - b.r.tier
      || Math.round(b.r.blended / STRENGTH_BAND) - Math.round(a.r.blended / STRENGTH_BAND)
      || (b.r.median ?? 0) - (a.r.median ?? 0) || b.r.blended - a.r.blended || a.i - b.i)
    .map((x) => x.r);
}

/** One plain sentence for the reviewer: what was chosen, and why the others were not. */
export function explainRanking<T extends RankableDraft>(ranked: readonly RankedDraft<T>[], label: (d: T) => string): string {
  if (ranked.length === 0) return "";
  const line = (r: RankedDraft<T>) => {
    const price = r.median != null ? r.median.toFixed(2) : "no price";
    const market = r.fair != null ? `bookmakers ${Math.round(r.fair)}%, ` : "";
    return `${label(r.draft)} (${price}; ${market}blended ${Math.round(r.blended)}%)`;
  };
  const [best, ...rest] = ranked;
  const why = (r: RankedDraft<T>) => r.tier === 3 ? "price too short" : r.weak ? "under 55% likely" : r.tier > best.tier ? "lower-tier price" : "weaker";
  return `Chose ${line(best)}.` + (rest.length ? ` Passed over: ${rest.map((r) => `${label(r.draft)} (${why(r)})`).join(", ")}.` : "");
}
