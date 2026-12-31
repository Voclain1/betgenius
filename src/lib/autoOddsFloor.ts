import { findSelection, toBookmakerSelection, type FixtureOdds } from "@/lib/odds";
import { devigProbability } from "@/lib/marketConfirmed";

/**
 * Publication-value floor for automatically generated, bookmaker-quoted picks.
 * This is NOT a profitability/expected-value claim: 1.12 is the owner's
 * minimum useful displayed price. Use median rather than a single outlier.
 *
 * TEAM_TOTAL lines are retained by trimOdds (Total - Home / Total - Away,
 * generatable half-lines only) and judged on their real median like every
 * other market. A team total with NO exact quote still fails closed: a
 * team-under-2.5 recommendation must not evade this floor merely because no
 * comparable price exists.
 *
 * Other selections with no mapped/retained price remain on the existing
 * ordinary-generation path; they must not be presented as price-verified.
 * The VIP/PREMIUM and Bet of the Day gates remain independent and stricter.
 */
export const AUTO_MIN_MEDIAN_ODDS = 1.12;

export type AutoOddsFailure = {
  reason: "BELOW_MINIMUM_ODDS" | "TEAM_TOTAL_UNPRICED";
  marketType: string;
  selection: unknown;
  median: number | null;
};

export function automaticOddsFailure(
  odds: FixtureOdds | null,
  marketType: string,
  selection: unknown,
): AutoOddsFailure | null {
  // Draw No Bet has no cached executable quote, so it used to pass this floor
  // unchecked. Its fair price follows from the de-vigged 1X2 market, and the
  // executable price can only be at or below it: a fair price under the floor
  // means the real price is too (Brighton v Craiova DNB derived fair 1.07).
  if (marketType === "DRAW_NO_BET" && odds) {
    const side = (selection as { value?: string } | null)?.value;
    const h = devigProbability(odds, "Match Winner", "Home")?.probability, a = devigProbability(odds, "Match Winner", "Away")?.probability;
    if (h != null && a != null && h + a > 0 && (side === "HOME" || side === "AWAY")) {
      const fairOdds = (h + a) / (side === "HOME" ? h : a);
      if (fairOdds < AUTO_MIN_MEDIAN_ODDS) return { reason: "BELOW_MINIMUM_ODDS", marketType, selection, median: fairOdds };
    }
    return null;
  }
  const mapped = toBookmakerSelection(marketType, selection);
  if (marketType === "TEAM_TOTAL") {
    // Fail closed without an exact, reasonably-quoted price rather than
    // silently publishing a near-formality (e.g. team Under 2.5 at ~1.03).
    const sel = mapped && odds ? findSelection(odds, mapped.market, mapped.value) : null;
    if (!sel || !Number.isFinite(sel.median) || sel.bookmakers < 3) {
      return { reason: "TEAM_TOTAL_UNPRICED", marketType, selection, median: sel?.median ?? null };
    }
    return sel.median < AUTO_MIN_MEDIAN_ODDS
      ? { reason: "BELOW_MINIMUM_ODDS", marketType, selection, median: sel.median }
      : null;
  }
  if (!odds || !mapped) return null;
  const price = findSelection(odds, mapped.market, mapped.value)?.median;
  if (price == null || !Number.isFinite(price)) return null;
  return price < AUTO_MIN_MEDIAN_ODDS
    ? { reason: "BELOW_MINIMUM_ODDS", marketType, selection, median: price }
    : null;
}

export function automaticOddsRetryBlock(failures: readonly AutoOddsFailure[]): string {
  if (failures.length === 0) return "";
  const lines = failures.map((f) => {
    if (f.reason === "TEAM_TOTAL_UNPRICED") {
      return "  - TEAM_TOTAL: the required exact bookmaker line is not available for verification";
    }
    const mapped = toBookmakerSelection(f.marketType, f.selection);
    return `  - ${mapped ? `${mapped.market}, ${mapped.value}` : f.marketType}: median ${f.median?.toFixed(2) ?? "unavailable"}`;
  });
  return `
AUTOMATIC ODDS FLOOR — RECONSIDER YOUR PICKS.

The following proposed selections cannot be published:
${lines.join("\n")}

Do NOT repeat them. Find the strongest OTHER selection supported by the supplied
evidence, not an invented or artificially risky pick. A quoted price must be at
least ${AUTO_MIN_MEDIAN_ODDS.toFixed(2)}. A TEAM_TOTAL is allowed only when its
exact line is quoted at or above that floor. Match winner, double chance, match
goals and both teams to score are alternatives only when the match evidence
actually supports them. If no justified selection exists, return fewer picks.
`;
}

export class AutoOddsFloorError extends Error {
  constructor(match: string) {
    super(`No automatically generated pick with an acceptable quoted price remained for ${match}`);
    this.name = "AutoOddsFloorError";
  }
}
