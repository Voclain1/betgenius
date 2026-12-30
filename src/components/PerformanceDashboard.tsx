import { resultLabel } from "@/lib/performanceCopy";
import Link from "next/link";
import { MARKET_LABELS, CATEGORY_LABELS } from "@/lib/performanceLabels";
import {
  performanceSummary,
  performanceBreakdown,
  confirmedEntryOdds,
  duplicateIds,
  type PerformanceFilter,
  type PerformanceRow,
} from "@/lib/performanceTransparency";
const number = (n: number) => n.toLocaleString("en-NG");
const pct = (n: number | null) =>
  n == null ? "Not enough results yet" : `${(n * 100).toFixed(1)}%`;
const oddsFmt = (n: number | null) => (n == null ? "—" : n.toFixed(2));
const coverageFmt = (n: number | null) =>
  n == null ? "0.0%" : `${(n * 100).toFixed(1)}%`;
const date = (d: Date | null) =>
  d
    ? d.toLocaleString("en-GB", {
        timeZone: "Africa/Lagos",
        dateStyle: "medium",
        timeStyle: "short",
      }) + " WAT"
    : "Unavailable";
const EXCLUSION_LABELS: Record<string, string> = {
  MISSING_FIXTURE: "no matching fixture on file",
  MISSING_TIMESTAMPS: "missing publication or result time",
  PUBLISHED_AFTER_KICKOFF: "published after kickoff",
  SETTLED_OUT_OF_RANGE: "result time out of range",
  MISSING_FINAL_SCORE: "no final score on file",
  INVALID_SELECTION: "choice could not be read",
  QUARTER_LINE: "quarter-goal line",
  SCORE_DISAGREEMENT: "final score disagrees with the recorded result",
  DUPLICATE: "repeated match, market and selection",
  MISSING_ODDS_SNAPSHOT: "checked result without confirmed odds (left out of Estimated Returns only)",
  REWRITTEN: "checked result changed during preparation, so its odds are not used in Estimated Returns",
};
const field =
  "min-h-11 min-w-0 w-full rounded-xl border border-brand-border bg-brand-card px-3 text-sm";
export function PerformanceDashboard({
  rows,
  filter: f,
  truncated,
  start,
  end,
  signedIn,
}: {
  rows: PerformanceRow[];
  filter: PerformanceFilter;
  truncated: boolean;
  start: Date;
  end: Date;
  signedIn: boolean;
}) {
  const filtered = rows.filter(
    (r) =>
      (!f.team ||
        `${r.homeTeam} ${r.awayTeam}`
          .toLowerCase()
          .includes(f.team.toLowerCase())) &&
      (!f.category || r.category === f.category) &&
      (!f.market || r.marketType === f.market) &&
      (!f.league || r.leagueName === f.league) &&
      (!f.outcome ||
        (f.outcome === "OTHER"
          ? !["WON", "LOST", "VOID", "PENDING"].includes(r.outcome)
          : r.outcome === f.outcome)),
  );
  const allDuplicates = duplicateIds(rows);
  const summary = performanceSummary(filtered, end, {
      duplicates: allDuplicates,
    }),
    pages = Math.max(1, Math.ceil(filtered.length / 20)),
    page = Math.min(f.page, pages);
  // Rows arrive latest first (see loadPerformance); keep that order.
  const history = filtered.slice((page - 1) * 20, page * 20);
  const months = performanceBreakdown(filtered, "month", end, {
    duplicates: allDuplicates,
  }).sort(
    (a, b) => a.label.localeCompare(b.label),
  );
  const categorySlices = performanceBreakdown(filtered, "category", end, {
    duplicates: allDuplicates,
  });
  const href = (p: number) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(f))
      if (k !== "page" && v) q.set(k, String(v));
    q.set("page", String(p));
    return `/track-record?${q}#history`;
  };
  const comparisons = (
    dimension: "category" | "marketType" | "leagueName",
    title: string,
  ) => (
    <section aria-label={title}>
      <h2 className="mb-3 text-base font-bold">{title}</h2>
      <div className="divide-y divide-brand-border">
        {performanceBreakdown(filtered, dimension, end, {
            duplicates: allDuplicates,
          })
          .slice(0, 20)
          .map((s) => (
            <div
              key={s.label}
              className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-3 text-sm"
            >
              <div className="min-w-0 break-words">
                {(dimension === "category"
                  ? CATEGORY_LABELS[s.label]
                  : dimension === "marketType"
                    ? MARKET_LABELS[s.label]
                    : null) ?? (dimension === "leagueName" ? s.label : "Other")}
                <span className="mt-1 block text-xs text-gray-400">
                  {s.won} won · {s.lost} lost · {s.verified} checked /{" "}
                  {s.published} predictions
                </span>
                {dimension === "category" && (
                  <span className="mt-1 block text-xs text-gray-400">
                    Odds at publication: average {oddsFmt(s.avgEntryOdds)} ·
                    median {oddsFmt(s.medianEntryOdds)} · coverage{" "}
                    {coverageFmt(s.oddsCoverage)} ({s.eligible}/
                    {s.seriesVerified} checked since 1 Jan 2027)
                    {s.returnPublishable
                      ? ` · ${pct(s.roi)} estimated return`
                      : " · return not published yet"}
                  </span>
                )}
              </div>
              <span className="text-right text-xs font-semibold text-gray-300">
                {pct(s.rate)}
              </span>
            </div>
          ))}
      </div>
    </section>
  );
  return (
    <div className="space-y-7">
      <header>
        <p className="text-[11px] font-bold uppercase tracking-[.18em] text-brand">
          Track Record
        </p>
        <h1 className="mt-2 text-2xl font-black tracking-tight sm:text-4xl">
          Prediction Results
        </h1>
        <p className="mt-2 text-sm text-gray-400">
          See how past predictions finished and compare results over time.
        </p>
      </header>

      <p className="text-xs leading-relaxed text-gray-400">
        {start.toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" })}–
        {end.toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" })} · West
        Africa Time ·{" "}
        {signedIn ? "Predictions included in your plan" : "Public predictions"}.{" "}
        {truncated &&
          "Showing the most recent 5,000 predictions in this period. Choose a shorter period to see earlier results."}
      </p>
      <dl className="grid grid-cols-2 gap-x-5 gap-y-5 border-b border-brand-border pb-5 sm:grid-cols-4">
        {[
          ["Win Rate", pct(summary.rate)],
          ["Checked wins & losses", summary.decided],
          ["Predictions", summary.published],
          ["Finished results", summary.recordedSettled],
        ].map(([label, value]) => (
          <div key={String(label)}>
            <dt className="text-xs text-gray-400">{label}</dt>
            <dd className="mt-1 text-xl font-bold tabular-nums sm:text-2xl">
              {typeof value === "number" ? number(value) : value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-xs leading-relaxed text-gray-400">
        All results: {summary.counts.WON} won · {summary.counts.LOST} lost ·{" "}
        {summary.counts.VOID} void · {summary.counts.PENDING} pending ·{" "}
        {summary.other} need review. Win Rate uses only predictions whose
        published choice and final score we can check. {summary.unverified}{" "}
        finished results are left out because checks are incomplete or entries
        overlap. A high win rate does not guarantee a profit.
      </p>
      {Object.entries(summary.exclusionReasonCounts).length > 0 && (
        <p className="text-xs leading-relaxed text-gray-400">
          Why finished results are left out:{" "}
          {Object.entries(summary.exclusionReasonCounts)
            .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0))
            .map(
              ([reason, count]) =>
                `${count} ${EXCLUSION_LABELS[reason] ?? reason.toLowerCase()}`,
            )
            .join("; ")}
          . One result can have more than one reason.
        </p>
      )}
      <form
        method="get"
        action="/track-record"
        aria-label="Filter past predictions"
        className="space-y-3 border-y border-brand-border py-3"
      >
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
          <label className="sr-only" htmlFor="history-team">
            Team
          </label>
          <input
            id="history-team"
            name="team"
            defaultValue={f.team}
            maxLength={80}
            placeholder="Search either team"
            className={field}
          />
          <button className="btn btn-primary min-h-11">Search</button>
        </div>
        <details>
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-gray-300">
            Dates & filters
          </summary>
          <div className="grid min-w-0 gap-3 py-3 sm:grid-cols-3">
            {(
              [
                [
                  "months",
                  "Period",
                  [1, 3, 6, 12].map((n) => [
                    String(n),
                    `${n} month${n === 1 ? "" : "s"}`,
                  ]),
                ],
                [
                  "category",
                  "Category",
                  [...new Set(rows.map((r) => r.category))]
                    .sort()
                    .map((v) => [v, CATEGORY_LABELS[v] ?? "Other category"]),
                ],
                [
                  "market",
                  "Market",
                  [...new Set(rows.map((r) => r.marketType))]
                    .sort()
                    .map((v) => [v, MARKET_LABELS[v] ?? "Other market"]),
                ],
                [
                  "league",
                  "Competition",
                  [
                    ...new Set(
                      rows
                        .map((r) => r.leagueName)
                        .filter((v): v is string => !!v),
                    ),
                  ]
                    .sort()
                    .map((v) => [v, v]),
                ],
                [
                  "outcome",
                  "Result",
                  ["WON", "LOST", "VOID", "PENDING", "OTHER"].map((v) => [
                    v,
                    resultLabel(v),
                  ]),
                ],
              ] as Array<[keyof PerformanceFilter, string, string[][]]>
            ).map(([key, label, options]) => (
              <label key={key} className="min-w-0 text-xs text-gray-400">
                {label}
                <select
                  className={`${field} mt-1`}
                  name={key}
                  defaultValue={String(f[key])}
                >
                  {key !== "months" && <option value="">All</option>}
                  {options.map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <Link
            href="/track-record"
            className="inline-flex min-h-11 items-center text-xs text-brand"
          >
            Reset filters
          </Link>
        </details>
      </form>
      {!filtered.length ? (
        <p role="status" className="py-5 text-sm text-gray-400">
          No past predictions found. Try another team, date or filter.
        </p>
      ) : (
        <>
          <section aria-labelledby="monthly-history">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="monthly-history" className="text-base font-bold">
                Monthly Performance
              </h2>
              <span className="text-xs text-gray-400">
                By match month · 20 checked wins or losses needed
              </span>
            </div>
            <div className="mt-4 space-y-3">
              {months.map((s) => (
                <div
                  key={s.label}
                  className="grid grid-cols-[5rem_minmax(0,1fr)_auto] items-center gap-3 text-xs"
                >
                  <span>{s.label}</span>
                  <div
                    className="h-1.5 rounded-full bg-brand-border"
                    aria-hidden
                  >
                    <div
                      className="h-full rounded-full bg-brand"
                      style={{ width: `${(s.rate ?? 0) * 100}%` }}
                    />
                  </div>
                  <span className="text-right text-gray-400">
                    {s.rate == null
                      ? `${s.decided} checked`
                      : `${pct(s.rate)} · ${s.decided} checked`}
                  </span>
                </div>
              ))}
            </div>
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            {comparisons("category", "Results by Category")}
            {comparisons("marketType", "Results by Market")}
          </div>
          <details className="border-y border-brand-border py-2">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">
              Results by League
            </summary>
            {comparisons("leagueName", "Results by League")}
            <p className="text-xs text-gray-400">
              Showing up to 20 leagues with the most predictions. Choose a
              league in the filters to see another.
            </p>
          </details>
        </>
      )}
      <section
        aria-labelledby="odds-coverage"
        className="border-y border-brand-border py-5"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="odds-coverage" className="text-base font-bold">
            Odds Coverage &amp; Estimated Returns
          </h2>
          <span className="text-xs text-gray-400">
            Clean series from 1 January 2027
          </span>
        </div>
        <p className="mt-2 text-sm font-semibold">
          {summary.returnPublishable
            ? `${pct(summary.roi)} estimated return · ${summary.units!.toFixed(2)} points`
            : `Return not published yet — odds coverage ${coverageFmt(summary.oddsCoverage)}`}
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-4 sm:grid-cols-4">
          {[
            ["Average odds at publication", oddsFmt(summary.avgEntryOdds)],
            ["Median odds at publication", oddsFmt(summary.medianEntryOdds)],
            ["Odds coverage", coverageFmt(summary.oddsCoverage)],
            [
              "Checked with confirmed odds",
              `${summary.eligible} / ${summary.seriesVerified}`,
            ],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-gray-400">{label}</dt>
              <dd className="mt-1 text-xl font-bold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs leading-relaxed text-gray-400">
          {summary.returnPublishable
            ? `Based on ${summary.eligible} checked results with confirmed odds at publication, assuming 1 point on each. Voids refund the point. These are calculations using recorded odds, not real bets or anyone’s earnings.`
            : `Not enough confirmed past odds to publish a return. A return is shown only when at least 80% of checked results since 1 January 2027 have confirmed odds at publication and at least 100 such results are included. ${summary.excluded} checked results in this series are left out. Odds are the confirmed price captured when the pick was published; gaps are never filled with later odds. Any return shown is a calculation using recorded odds, not real bets or anyone’s earnings. No pick is guaranteed. 18+.`}
        </p>
        {categorySlices.length > 0 && (
          <div className="mt-4 divide-y divide-brand-border border-t border-brand-border">
            {categorySlices.map((s) => (
              <div
                key={s.label}
                className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-3 text-sm"
              >
                <div className="min-w-0 break-words">
                  {CATEGORY_LABELS[s.label] ?? "Other category"}
                  <span className="mt-1 block text-xs text-gray-400">
                    {s.seriesVerified} checked since 1 Jan 2027 · average{" "}
                    {oddsFmt(s.avgEntryOdds)} · median{" "}
                    {oddsFmt(s.medianEntryOdds)} · coverage{" "}
                    {coverageFmt(s.oddsCoverage)}
                  </span>
                </div>
                <span className="text-right text-xs font-semibold text-gray-300">
                  {s.returnPublishable
                    ? `${pct(s.roi)} return`
                    : "Return not published yet"}
                </span>
              </div>
            ))}
          </div>
        )}
        {months.some((s) => s.seriesVerified > 0) && (
          <p className="mt-3 text-xs leading-relaxed text-gray-400">
            By month:{" "}
            {months
              .filter((s) => s.seriesVerified > 0)
              .map(
                (s) =>
                  `${s.label} coverage ${coverageFmt(s.oddsCoverage)} (${s.eligible}/${s.seriesVerified}), average ${oddsFmt(s.avgEntryOdds)}, median ${oddsFmt(s.medianEntryOdds)}`,
              )
              .join("; ")}
            .
          </p>
        )}
      </section>
      <details className="border-b border-brand-border pb-3">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">
          How Results Are Calculated
        </summary>
        <div className="space-y-3 text-xs leading-relaxed text-gray-400">
          <p>
            Win Rate is checked wins divided by checked wins and losses. Voids
            do not count towards it. We show a rate only after 20 checked wins
            or losses.
          </p>
          <p>
            To include a result in the Win Rate, we need the published choice,
            a publication time before kickoff, and a final score that agrees
            with the result. Confirmed odds recorded around publication are
            additionally required for Estimated Returns only, because that
            figure uses a price; a checked result without confirmed odds
            still counts towards the Win Rate. Without the result checks, a
            prediction stays in All results but is left out of checked
            figures. This checked group may not represent every prediction we
            publish.
          </p>
          <p>
            The dates cover predictions published and played during your chosen
            period, using West Africa Time. Categories use the prediction’s
            current category, which may differ from its category when first
            published. Monthly figures use the match date.
          </p>
          <p>
            If the same match, market and selection appear more than once, we
            leave those entries out of checked figures rather than choose
            between them. Different selections or markets from one match can
            still appear separately. We
            also leave out results we cannot confirm, including bets with
            part-wins or part-losses and quarter-goal lines.
          </p>
          <p>
            Estimated Returns assumes 1 point on each included prediction,
            using the confirmed price captured when the pick was published. A
            win adds the odds minus 1 point; a loss subtracts 1 point; a void
            refunds the point, with no profit or loss. The return percentage
            is total profit or loss divided by all points staked, including
            voids. Returns are published only for the clean series from 1
            January 2027, and only when odds coverage is at least 80% of
            checked results in that series with at least 100 included
            results. Earlier results keep their checked win rate; their
            returns stay unpublished. Average and median odds at publication
            and coverage are shown for every category, month and period so
            the sample behind any return can be seen. No pick is guaranteed.
            18+.
          </p>
          <p>
            We never fill gaps with today’s odds. Missing or conflicting odds
            are left out of Estimated Returns, and incomplete results are left
            out of checked figures. Recorded
            odds do not prove that a bookmaker would have accepted your bet at
            that price.
          </p>
          <p>
            A complete history of earlier published choices and later result
            changes is not available. Each prediction page explains what can be
            checked. These past results do not predict future success.
          </p>
          <p>
            Longest checked winning run: {summary.winStreak}; losing run:{" "}
            {summary.lossStreak}. Runs follow match kickoff order. A void,
            pending result, repeated entry or incomplete check ends a run. These
            are sequences of predictions, not a betting strategy.
          </p>
        </div>
      </details>
      <section
        id="history"
        aria-labelledby="history-heading"
        className="scroll-mt-24"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="history-heading" className="text-lg font-bold">
            Past Predictions
          </h2>
          <span className="text-xs text-gray-400">
            {filtered.length} predictions · latest matches first
          </span>
        </div>
        <div className="mt-3 divide-y divide-brand-border">
          {history.map((r) => (
            <article
              key={r.id}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-3 py-4"
            >
              <div className="min-w-0">
                <p className="text-[11px] text-gray-400">
                  {r.leagueName ?? "League not listed"} · {date(r.kickoff)}
                </p>
                <h3 className="mt-1 break-words text-sm font-bold">
                  <Link
                    href={`/track-record/prediction/${r.id}`}
                    className="hover:text-brand"
                  >
                    {r.homeTeam ?? "Home"} vs {r.awayTeam ?? "Away"}
                  </Link>
                </h3>
                <p className="mt-1 break-words text-xs text-gray-300">
                  {r.market} · {r.pick}
                </p>
                <p className="mt-1 text-[11px] text-gray-400">
                  {confirmedEntryOdds(r)
                    ? `Odds at publication ${confirmedEntryOdds(r)!.toFixed(2)}`
                    : "Past odds not available"}
                </p>
              </div>
              <span className="text-xs font-semibold text-gray-300">
                {resultLabel(r.outcome)}
              </span>
            </article>
          ))}
        </div>
        <nav
          aria-label="Past predictions pages"
          className="mt-3 flex min-h-11 items-center justify-between gap-3 text-sm"
        >
          {page > 1 ? (
            <Link href={href(page - 1)} className="text-brand">
              Previous
            </Link>
          ) : (
            <span />
          )}
          <span className="text-xs text-gray-400">
            {page} / {pages}
          </span>
          {page < pages ? (
            <Link href={href(page + 1)} className="text-brand">
              Next
            </Link>
          ) : (
            <span />
          )}
        </nav>
      </section>
      <Link
        href="/predictions"
        className="inline-flex min-h-11 items-center text-sm font-semibold text-brand"
      >
        See today’s predictions →
      </Link>
    </div>
  );
}
