import { kickoffLabel, footballDate } from "@/lib/footballTime";
import { SavePredictionButton } from "@/components/SavePredictionButton";
import { Fragment } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { LeagueBadge } from "@/components/LeagueBadge";
import { MatchLink } from "@/components/MatchLink";
import { TeamCrest } from "@/components/TeamCrest";
import { getLeagueVisual } from "@/lib/leagueVisual";
import { ScoreCell } from "@/components/LiveScores";
import { leagueSlug, matchSlug } from "@/lib/slug";
import { competitionPredictionsHref } from "@/lib/cupConfig";
import { OUTCOME_STYLES } from "@/lib/outcomeStyles";
import { textTone } from "@/lib/tone";
import { standalonePickText } from "@/lib/markets";
import { SHOW_PUBLIC_CONFIDENCE } from "@/lib/publicConfidence";

export type PredictionTableRow = {
  id: string;
  leagueApiId?: number | null;
  leagueName?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  /** API-Football team ids; when present, each team name shows its crest. */
  homeTeamApiId?: number | null;
  awayTeamApiId?: number | null;
  kickoff?: string | Date | null;
  pick: string;
  /** With `market`, lets a bare BTTS "Yes"/"No" read "BTTS No" (standalonePickText). */
  marketType?: string | null;
  market?: string | null;
  overUnder?: string | null;
  confidence: number | null;
  /** Settled result; populated only on the Yesterday view. See PredictionRow. */
  outcome?: string | null;
  locked?: boolean;
  /** The match's final score, stored when the tip settles. */
  finalHomeScore?: number | null;
  finalAwayScore?: number | null;
  /**
   * Provider status short code for the fixture, when a loader has one from the
   * captured result record (Sprint 03). Optional and additive: rows without it
   * render as before, with a status word from the clock alone.
   */
  matchStatus?: string | null;
  correctScore?: {pick:string;score:string}|null;
  fixture?: {
    kickoff: string | Date;
    league: { name: string };
    homeTeam: { name: string };
    awayTeam: { name: string };
  } | null;
};

/**
 * Kickoff as a machine-readable `<time>`, set as two short lines: the time, then
 * the date and zone. One line of "Sat 08:36 WAT" wrapped to three in the
 * narrow column, and carried a weekday with no date, which on a team or league
 * page (several weeks of fixtures in one list) does not say which Saturday.
 */
function KickoffStack({ at }: { at: string | Date }) {
  const d = new Date(at);
  if (!Number.isFinite(d.getTime())) return <span>—</span>;
  const time = footballDate(d, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const day = footballDate(d, { weekday: "short", day: "numeric", month: "short" });
  return (
    <time dateTime={d.toISOString()} title={kickoffLabel(d)} className="block whitespace-nowrap leading-tight">
      <span className="block font-bold tabular-nums text-gray-200">
        {time} <span className="text-[11px] font-semibold text-gray-500">WAT</span>
      </span>
      <span className="block text-[11px] font-semibold text-gray-500">{day}</span>
    </time>
  );
}

/**
 * `ads` is OPT-IN and defaults to nothing.
 *
 * This table is rendered by the homepage's Featured excerpt and by the account
 * dashboard as well as by a category feed, and neither of those should grow an
 * ad because a feed wanted one. A caller that passes nothing gets exactly the
 * markup this component produced before in-feed ads existed.
 *
 * Each entry is placed AFTER its `after`-th row, as a single full-width row
 * spanning every column. A row is the smallest thing a table can interrupt
 * cleanly: the band sits between two complete `<tr>`s and can never land
 * inside one, which is the rule in AdPlacements.tsx expressed in table terms.
 */
export function PredictionsTable({
  rows,
  ads = [],
  linkRows = false,
  showCorrectScore = false,
}: {
  rows: PredictionTableRow[];
  ads?: { after: number; node: React.ReactNode }[];
  /**
   * Opt-in: the pick links to the match's prediction page and each row ends in
   * an arrow button to it, so the compact row is the way in to the full tip.
   * Off by default, so every other caller keeps its markup.
   */
  linkRows?: boolean;
  /** Today/Featured only; homepage never passes this. */
  showCorrectScore?: boolean;
}) {
  // The column appears only when a row actually carries a result, so the
  // default (today) table renders with precisely the columns it had before.
  const showOutcome = rows.some((r) => r.outcome && r.outcome !== "PENDING");
  // Counted, not hard-coded: an ad row spanning the wrong number of columns
  // would either leave a gap or stretch the table. Seven fixed columns —
  // League, Match, Pick, Score, Goals outlook, Confidence, Kickoff — plus Result
  // when it is showing and the open arrow when rows link.
  const columnCount = (SHOW_PUBLIC_CONFIDENCE ? 7 : 6) + (showCorrectScore ? 1 : 0) + (showOutcome ? 1 : 0) + (linkRows ? 1 : 0);
  const adAfter = new Map(ads.map((a) => [a.after, a.node]));
  // PHONES (below sm) get the same table, re-flowed: every row is a grid
  //
  //   [flag] Competition · Sat 15:00        74%   >
  //   [crest] Home team                  (score)
  //   [crest] Away team
  //   TIP  Home team or Draw              (result)
  //
  // so team names and the pick each keep a full line instead of breaking over
  // four squeezed columns. One table, not a second phone-only list: a second
  // copy would also render every in-feed ad twice, one of them hidden.
  return (
    // Phone: each tip is its own card with space between, rather than rows
    // ruled off inside one box. From sm up, the one bordered table.
    <div className="sm:overflow-x-auto sm:rounded-3xl sm:border sm:border-brand-border sm:bg-brand-card">
      <table className="block w-full text-sm sm:table">
        <thead className="hidden bg-brand-bg/60 text-left text-[10px] font-bold uppercase tracking-[0.14em] text-gray-500 sm:table-header-group">
          <tr>
            <th className="px-3 py-3">League</th>
            <th className="px-3 py-3">Match</th>
            <th className="px-3 py-3">{showCorrectScore ? "Main tip" : "Pick"}</th>
            {showCorrectScore && <th className="hidden px-3 py-3 sm:table-cell">Predicted score</th>}
            <th className="px-3 py-3">Score</th>
            {showOutcome && <th className="px-3 py-3">Result</th>}
            {/* The model's general goals view, not a second priced tip: a muted
                "Goals outlook" rather than a column that reads like the Pick. */}
            <th className="hidden px-3 py-3 sm:table-cell">Goals outlook</th>
            {SHOW_PUBLIC_CONFIDENCE && <th className="hidden px-3 py-3 text-right md:table-cell">Confidence</th>}
            <th className="hidden px-3 py-3 md:table-cell">Kickoff</th>
            {linkRows && <th className="px-3 py-3"><span className="sr-only">Open</span></th>}
          </tr>
        </thead>
        <tbody className="block space-y-2 sm:table-row-group sm:space-y-0 sm:divide-y sm:divide-brand-border">
          {rows.map((p, index) => {
            const home = p.homeTeam ?? p.fixture?.homeTeam.name;
            const away = p.awayTeam ?? p.fixture?.awayTeam.name;
            const kickoff = p.kickoff ?? p.fixture?.kickoff;
            const leagueName = p.leagueName ?? p.fixture?.league.name;
            const ad = adAfter.get(index + 1);
            // Every row links to its match page; `linkRows` only adds the arrow column.
            const slug = home ? matchSlug({ homeTeam: home, awayTeam: away, kickoff }) : null;
            const matchHref = slug ? `/predictions/match/${slug}` : null;
            const visual = getLeagueVisual(p.leagueApiId);
            // The date is included: a weekday alone is ambiguous in a list that spans weeks.
            const whenDate = kickoff ? new Date(kickoff) : null;
            const when = whenDate && Number.isFinite(whenDate.getTime()) ? `${footballDate(whenDate, { weekday: "short", day: "numeric", month: "short" })} ${footballDate(whenDate, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} WAT` : null;
            return (
              <Fragment key={p.id}>
              <tr className="relative grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1 rounded-2xl bg-brand-card px-3.5 py-2.5 ring-1 ring-brand-border transition active:ring-brand/60 sm:static sm:table-row sm:rounded-none sm:bg-transparent sm:p-0 sm:ring-0 sm:hover:bg-brand-bg/40">
                {/* Phone: competition and kickoff on the row's top line. */}
                <td className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 text-[10.5px] font-semibold text-gray-500 sm:hidden">
                  {visual && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={visual.src} alt="" width={12} height={12} loading="lazy" className="shrink-0 rounded-sm object-contain" />
                  )}
                  <span className="truncate">{visual?.name ?? leagueName ?? "—"}</span>
                  {when && whenDate && <time dateTime={whenDate.toISOString()} className="shrink-0">· {when}</time>}
                </td>
                <td className="hidden px-3 py-3 sm:table-cell">
                  {leagueName ? (
                    <Link href={competitionPredictionsHref(p.leagueApiId, leagueSlug(leagueName, p.leagueApiId))}>
                      <LeagueBadge leagueApiId={p.leagueApiId} leagueName={leagueName} showName={false} />
                    </Link>
                  ) : (
                    <LeagueBadge leagueApiId={p.leagueApiId} leagueName={leagueName} showName={false} />
                  )}
                </td>
                {/* Phone: one line per team, never broken mid-name. The teams
                    are the row's link, stretched (after:inset-0) over the whole
                    row so a tap anywhere on the tip opens its prediction. */}
                <td className="col-start-1 row-start-2 min-w-0 sm:hidden">
                  {(() => {
                    const teams = [
                      { name: home, id: p.homeTeamApiId },
                      { name: away, id: p.awayTeamApiId },
                    ].map((t, i) => (
                      <span key={i} className="flex min-w-0 items-center gap-2">
                        <TeamCrest teamApiId={t.id} name={t.name} size={14} />
                        <span className="truncate text-sm font-bold leading-snug text-gray-100">{t.name ?? "—"}</span>
                      </span>
                    ));
                    return matchHref ? (
                      <Link href={matchHref} className="block space-y-0.5 after:absolute after:inset-0 after:content-['']">
                        {teams}
                      </Link>
                    ) : (
                      <div className="space-y-0.5">{teams}</div>
                    );
                  })()}
                </td>
                <td className="hidden px-3 py-3 sm:table-cell">
                  <span className="font-bold text-gray-100"><MatchLink homeTeam={home} awayTeam={away} kickoff={kickoff} homeTeamApiId={p.homeTeamApiId} awayTeamApiId={p.awayTeamApiId} /></span>
                </td>
                {/* An ungraded phone row has no result in column two. Let its tip use
                    that space so a long status beside the teams cannot squeeze
                    the selection into several extra lines. Desktop columns stay the same. */}
                <td className={`col-start-1 row-start-3 min-w-0 text-sm font-black text-brand sm:px-3 sm:py-3 sm:text-sm ${!p.outcome || p.outcome === "PENDING" ? "col-span-2 sm:col-span-1" : ""}`}>
                  <span className="mr-1.5 text-[9.5px] font-bold uppercase tracking-[0.14em] text-gray-500 sm:hidden">{showCorrectScore ? "Main tip" : "Tip"}</span>
                  {matchHref ? (
                    <Link href={matchHref} className="hover:underline">{p.locked ? "LOCKED" : standalonePickText(p.pick, p.marketType, p.market)}</Link>
                  ) : p.locked ? "LOCKED" : standalonePickText(p.pick, p.marketType, p.market)}
                  {showCorrectScore && p.correctScore && !p.locked && <span className="block text-[11px] font-semibold text-gray-400 sm:hidden">Extra pick · Correct score <span className="font-black text-gray-200">{p.correctScore.score.replace("-", "–")}</span></span>}
                </td>
                {showCorrectScore && <td className="hidden px-3 py-3 sm:table-cell"><span className="text-sm font-black tabular-nums text-gray-100">{p.locked ? "—" : p.correctScore?.score.replace("-", "–") ?? "—"}</span>{p.correctScore && !p.locked && <span className="block text-[10px] font-semibold uppercase tracking-[0.12em] text-gray-500">Extra pick</span>}</td>}
                <td className="col-start-2 row-start-2 whitespace-nowrap text-right sm:px-3 sm:py-3 sm:text-left">
                  <ScoreCell
                    homeTeamApiId={p.homeTeamApiId}
                    awayTeamApiId={p.awayTeamApiId}
                    kickoff={kickoff}
                    finalHomeScore={p.finalHomeScore}
                    finalAwayScore={p.finalAwayScore}
                    statusCode={p.matchStatus}
                    emptyClassName="hidden sm:inline"
                  />
                </td>
                {showOutcome && (
                  <td className={`col-start-2 row-start-3 text-right sm:px-3 sm:py-3 sm:text-left ${!p.outcome || p.outcome === "PENDING" ? "hidden sm:table-cell" : ""}`}>
                    {p.outcome && p.outcome !== "PENDING" ? (
                      <span className={`text-[11px] font-black uppercase tracking-[0.1em] ${textTone(OUTCOME_STYLES[p.outcome] ?? "text-gray-400")}`}>{p.outcome}</span>
                    ) : (
                      <span className="hidden text-xs text-gray-500 sm:inline">—</span>
                    )}
                  </td>
                )}
                {/* Masked with the pick: the line is generated from the pick
                    itself ("Over 2.5"), so showing it on a locked row would
                    hand over the tip the lock is withholding. */}
                <td className="hidden px-3 py-3 sm:table-cell">
                  {/* 640-767px only: the kickoff cell (which carries the save
                      control from md up) is hidden there, so it sits here. */}
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs text-gray-500">{p.locked || p.marketType === "OVER_UNDER" ? "—" : p.overUnder ?? "—"}</span>
                    {!p.locked && <SavePredictionButton predictionId={p.id} source="card" size="sm" className="-my-2 hidden shrink-0 sm:inline-flex md:hidden" />}
                  </div>
                </td>
                {SHOW_PUBLIC_CONFIDENCE && <td className="col-start-2 row-start-1 text-right text-xs font-black tabular-nums text-gray-100 sm:hidden md:table-cell md:px-3 md:py-3 md:text-sm">{p.confidence != null ? <><span className="sr-only">Confidence </span>{p.confidence}%</> : "—"}</td>}
                <td className="hidden px-3 py-3 text-gray-400 md:table-cell">
                  {/* The save control rides in this cell rather than a new
                      column, so the column count, the ad rows and the phone
                      grid are unchanged. Never on a locked row. */}
                  <div className="flex items-center justify-between gap-1">
                    {kickoff ? <KickoffStack at={kickoff} /> : <span>—</span>}
                    {!p.locked && <SavePredictionButton predictionId={p.id} source="card" className="-my-2 shrink-0" />}
                  </div>
                </td>
                {/* Phone, without the arrow column: a chevron that says the row opens. */}
                {/* Phone, without the arrow column: the save control on top and a
                    chevron that says the row opens, in the one column the grid
                    already has — no new column, so the phone layout and the ad
                    rows' colSpan are unchanged. The button sits above the
                    row's stretched link (relative z-10) so a tap on it saves
                    rather than navigates. */}
                {!linkRows && (matchHref || !p.locked) && (
                  <td className="relative z-10 col-start-3 row-span-3 row-start-1 flex h-full flex-col items-center justify-between gap-1 text-gray-500 sm:hidden">
                    {!p.locked ? <SavePredictionButton predictionId={p.id} source="card" size="sm" className="-mr-1.5 -mt-1" /> : <span />}
                    {matchHref && <ChevronRight aria-hidden className="pointer-events-none h-4 w-4" />}
                  </td>
                )}
                {linkRows && (
                  <td className="relative z-10 col-start-3 row-span-3 row-start-1 flex h-full flex-col items-end justify-between gap-1 text-right sm:static sm:table-cell sm:px-3 sm:py-3">
                    {!p.locked && <SavePredictionButton predictionId={p.id} source="card" size="sm" className="-mr-0.5 -mt-1 sm:hidden" />}
                    {matchHref && (
                      <Link
                        href={matchHref}
                        aria-label={`Open the prediction for ${home} vs ${away}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-brand-border text-gray-300 transition hover:border-brand hover:text-brand"
                      >
                        <ChevronRight aria-hidden className="h-3.5 w-3.5" />
                      </Link>
                    )}
                  </td>
                )}
              </tr>
              {/* p-0 so the band's own padding is the only padding — a cell's
                  px-3 py-2 would inset the rule lines and stop it reading as a
                  full-width break in the table. */}
              {ad && (
                <tr className="block sm:table-row">
                  <td colSpan={columnCount} className="block p-0 sm:table-cell">
                    {ad}
                  </td>
                </tr>
              )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
