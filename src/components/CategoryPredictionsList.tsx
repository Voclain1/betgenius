import { Fragment } from "react";
import { PredictionCard, type PredictionRow } from "@/components/PredictionCard";
import { PredictionsTable, type PredictionTableRow } from "@/components/PredictionsTable";
import { AdInFeed } from "@/components/ads/AdPlacements";
import { feedAdPositions } from "@/lib/ads";
import type { PredictionCategory } from "@/lib/enums";
import type { PredictionView } from "@/lib/predictionView";

/**
 * Rendering shared between /predictions/[category] and the account dashboard
 * once each has already resolved which rows a viewer is allowed to see —
 * TODAY renders as a table, every other category as a card grid.
 *
 * `view` lets a non-TODAY feed render as the same table instead ("compact"):
 * no reasoning, one row per pick, same rows in the same order and the same
 * in-feed ad positions. TODAY ignores it and is always the table. The default
 * is "detailed", so callers that pass nothing — the dashboard included — get
 * exactly the markup they had before the option existed.
 *
 * `withAds` IS OPT-IN AND MUST STAY THAT WAY. The account dashboard renders
 * this same component, and /dashboard is one of the routes that carries no
 * advertising at all. Defaulting this to true would put ads there through a
 * shared component rather than through the route's own file, which is exactly
 * the shape of mistake scripts/check-ad-placement.ts now walks the import
 * graph to catch.
 */
export function CategoryPredictionsList({
  category,
  rows,
  withAds = false,
  view = "detailed",
  reasoningExcerpt = false,
  linkRows = false,
  showCorrectScore = false,
  midFeedPromo,
}: {
  /** The feed's category. Omitted on team, league and cup pages, which mix categories. */
  category?: PredictionCategory;
  rows: (PredictionRow & PredictionTableRow)[];
  withAds?: boolean;
  view?: PredictionView;
  /** Detailed cards show a short reasoning excerpt with "Show full reasoning" (team pages). */
  reasoningExcerpt?: boolean;
  /** Compact rows link to the match's prediction page (see PredictionsTable). */
  linkRows?: boolean;
  showCorrectScore?: boolean;
  /**
   * Opt-in paid-plan banner placed BETWEEN tips (after the 6th pick, or
   * halfway on a short feed), never above the first tip — category pages
   * pass it so readers reach picks before any sales block (Voclain,
   * 29 Dec 2026). It replaces the in-feed ad at the same position rather
   * than stacking two promotions. Dashboard/other callers pass nothing.
   */
  midFeedPromo?: React.ReactNode;
}) {
  if (rows.length === 0) {
    return <div className="card text-gray-400">{emptyFeedMessage(category)}</div>;
  }

  // Empty on the dashboard. A feed too short to interrupt (Banker, VIP,
  // Premium on most days) gets one band after its last pick instead of none.
  const between = withAds ? feedAdPositions(rows.length) : [];
  const positions = withAds && between.length === 0 ? [rows.length] : between;

  // Between tips, not on top: after 6 picks on a full feed, halfway on a
  // short one, and not at all under 4 picks (the end-of-tips banner on the
  // category page covers those).
  const promoAfter = midFeedPromo && rows.length >= 4 ? Math.min(6, Math.ceil(rows.length / 2)) : null;
  const insertions: { after: number; node: React.ReactNode }[] = positions
    .filter((after) => after !== promoAfter)
    .map((after, i) => ({ after, node: <AdInFeed index={i} /> }));
  if (promoAfter != null) insertions.push({ after: promoAfter, node: midFeedPromo });
  insertions.sort((a, b) => a.after - b.after);

  // Said once above the list, never repeated on every card/row: the
  // scoreline is its own correct-score pick and does not change whether
  // the main tip wins (hybrid display, Voclain 31 Dec 2026).
  const predictedScoreNote = rows.some((r) => r.correctScore && !r.locked) ? (
    <p className="mb-3 text-xs leading-5 text-gray-500">
      Predicted score is a separate correct-score pick. It does not change whether the main tip wins.
    </p>
  ) : null;

  if (category === "TODAY" || view === "compact") {
    return (
      <>
        {predictedScoreNote}
        <PredictionsTable
          showCorrectScore={showCorrectScore}
          rows={rows}
          linkRows={linkRows}
          ads={insertions}
        />
      </>
    );
  }

  // No insertions: the original single grid, unchanged, rather than a
  // one-chunk wrapper that would alter the markup for no reason.
  if (insertions.length === 0) {
    return (
      <div>
        {predictedScoreNote}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {rows.map((p) => (
            <PredictionCard key={p.id} p={p} reasoningExcerpt={reasoningExcerpt} />
          ))}
        </div>
      </div>
    );
  }

  // Each group is its own complete grid, so a band sits BETWEEN two grids
  // rather than inside one. That is what guarantees a card is never split:
  // there is no arrangement of columns in which a full-width sibling of the
  // grid can land in the middle of a card.
  const groups: (PredictionRow & PredictionTableRow)[][] = [];
  let cursor = 0;
  for (const insertion of insertions) {
    groups.push(rows.slice(cursor, insertion.after));
    cursor = insertion.after;
  }
  groups.push(rows.slice(cursor));

  return (
    <div className="space-y-4">
      {predictedScoreNote}
      {groups.map((group, i) => (
        <Fragment key={i}>
          {group.length > 0 && (
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {group.map((p) => (
                <PredictionCard key={p.id} p={p} reasoningExcerpt={reasoningExcerpt} />
              ))}
            </div>
          )}
          {i < groups.length - 1 && insertions[i].node}
        </Fragment>
      ))}
    </div>
  );
}

/**
 * What an empty feed says. The paid tiers explain their bar instead of looking
 * broken: a day with no qualifying pick is a normal day for them (the floors
 * are hard and never relaxed to fill the feed), and readers paying for the
 * tier deserve to know that is why, not to wonder whether it stopped working.
 * The numbers are VIP_CONFIDENCE_FLOOR and PREMIUM_CONFIDENCE_FLOOR (src/lib/geniusCuration.ts).
 */
export function emptyFeedMessage(category?: PredictionCategory): string {
  if (category === "VIP" || category === "PREMIUM") {
    const name = category === "PREMIUM" ? "Premium" : "VIP";
    // Says why a day can be quiet, because it can be by design: a pick is
    // published only when the match analysis and the bookmakers' prices both
    // clear the tier's bar, and on international-break or cup-heavy days few
    // fixtures do. The bar is never lowered to fill the feed.
    return `No ${name} tips for this day yet. A ${name} pick is published only when our match analysis and the bookmakers' prices both clear the ${name} bar, so on quieter days, such as international breaks, there may be few or none. New picks are added through the day as markets open.`;
  }
  return "No published tips in this category yet.";
}
