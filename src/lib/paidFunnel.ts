/**
 * Plain-language paid-supply funnel for Paid Picks Review (26 Dec 2026).
 *
 * The dedicated pass already records its funnel on every JobRun
 * (considered / inScope / freshlyPriced / qualified / skipped reasons in
 * TargetSelection, plus gate outcomes in the route response). Nobody could
 * see it without reading raw job detail, so "why only 4 Premium on Boxing
 * Day?" was guesswork. This aggregates the LATEST run as a snapshot — runs
 * overlap the same 72h window, so summing stages across runs would
 * double-count fixtures — plus today's attempted/published totals, which
 * are per-run events and do sum. Pure: no database, no network.
 */

export type PaidFunnelRun = { ranAt: Date; detail: unknown };

export type PaidFunnel = {
  /** When the snapshot run happened, ISO. Null when no run is recorded yet. */
  lastRunAt: string | null;
  /** Games the pass looked at in its window (latest run). */
  lookedAt: number;
  /** ...in leagues the paid tiers may use, not already tried, no paid pick yet. */
  couldTry: number;
  /** ...with a fresh bookmaker price. */
  freshPrice: number;
  /** ...priced strong enough to be worth a paid attempt. */
  strongEnough: number;
  /** Why games stopped, plain words, biggest first (latest run). */
  stoppedBecause: Array<{ label: string; count: number }>;
  /** Distinct games attempted today (Lagos), across today's runs. */
  triedToday: number;
  /** Paid picks published by the pass today (Lagos), across today's runs. */
  publishedToday: number;
  /** Of today's attempts, how many were late adds (inside 12h of kickoff). */
  lateAddsToday: number;
};

const STOP_LABELS: Record<string, string> = {
  NO_FRESH_QUOTE: "No fresh bookmaker price yet",
  MARKET_BELOW_BAR: "Bookmakers rate it below the paid bar",
  ONLY_TOO_SHORT: "Too short a price to sell as a paid pick",
  NO_QUOTED_MARKET: "Not enough bookmakers pricing it",
  KICKOFF_DAY_QUOTA: "That day's attempt limit was already used",
  OUT_OF_SCOPE: "League not used for paid picks",
  NOT_YET_GENERATED: "Not analysed yet",
  NO_MATCH_CONTEXT: "Not enough match information yet",
  HAS_DEDICATED_PAID: "Already has a paid pick",
  ALREADY_ATTEMPTED: "Already tried",
  BACKING_OFF: "Waiting to retry after an error",
  OUTSIDE_WINDOW: "Outside the looking-ahead window",
};

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Lagos (UTC+1, no DST) calendar day key for a Date. */
function lagosDay(d: Date): string {
  return new Date(d.getTime() + 3_600_000).toISOString().slice(0, 10);
}

export function summarisePaidFunnel(runs: readonly PaidFunnelRun[], now: Date = new Date()): PaidFunnel {
  const sorted = [...runs].sort((a, b) => b.ranAt.getTime() - a.ranAt.getTime());
  const latest = sorted[0];
  const vp = obj(obj(latest?.detail).vipPremium);
  const skipped = obj(vp.skipped);
  const stoppedBecause = Object.entries(skipped)
    .map(([reason, count]) => ({ label: STOP_LABELS[reason] ?? "Other", count: num(count) }))
    .filter((s) => s.count > 0)
    .sort((a, b) => b.count - a.count);

  const today = lagosDay(now);
  const tried = new Set<string>();
  let publishedToday = 0;
  let lateAddsToday = 0;
  for (const run of sorted) {
    if (lagosDay(run.ranAt) !== today) continue;
    const detail = obj(run.detail);
    const runVp = obj(detail.vipPremium);
    publishedToday += num(runVp.published);
    const results = Array.isArray(detail.results) ? detail.results : [];
    for (const r of results) {
      const row = obj(r);
      if (row.ok !== true || typeof row.fixture !== "string") continue;
      const key = `${row.fixture}|${typeof row.kickoff === "string" ? row.kickoff : ""}`;
      if (tried.has(key)) continue;
      tried.add(key);
      // Late add: attempted inside 12h of kickoff (the old window edge).
      const kickoff = typeof row.kickoff === "string" ? Date.parse(row.kickoff) : NaN;
      if (Number.isFinite(kickoff) && kickoff - run.ranAt.getTime() < 12 * 3_600_000) lateAddsToday++;
    }
  }

  return {
    lastRunAt: latest ? latest.ranAt.toISOString() : null,
    lookedAt: num(vp.considered),
    couldTry: num(vp.inScope),
    freshPrice: num(vp.freshlyPriced),
    strongEnough: num(vp.qualified),
    stoppedBecause,
    triedToday: tried.size,
    publishedToday,
    lateAddsToday,
  };
}
