import { kickoffLabel, footballDay } from "@/lib/footballTime";
import Link from "next/link";
import { ChevronRight, Lock } from "lucide-react";
import { LeagueBadge } from "@/components/LeagueBadge";
import { MatchLink } from "@/components/MatchLink";
import { ScoreCell } from "@/components/LiveScores";
import { leagueSlug, matchSlug } from "@/lib/slug";
import { competitionPredictionsHref } from "@/lib/cupConfig";
import { MarketConfirmedBadge, type MarketConfirmation } from "@/components/MarketConfirmedBadge";
import { Prose } from "@/components/Prose";
import { stripUnsupportedStaff } from "@/lib/ai/staffClaims";
import { ReasoningExcerpt } from "@/components/ReasoningExcerpt";
import { categoryChipLabel } from "@/lib/categoryPredictions";
import { OUTCOME_STYLES } from "@/lib/outcomeStyles";
import { textTone } from "@/lib/tone";
import { SavePredictionButton } from "@/components/SavePredictionButton";
import type { PaidCardDetail } from "@/lib/paidFeedData";
import { OddsFigure } from "@/components/OddsFigure";
import { validOdds } from "@/lib/oddsFormat";
import { SHOW_PUBLIC_CONFIDENCE } from "@/lib/publicConfidence";

export type PredictionRow = {
  id: string;
  category: string;
  market: string;
  pick: string;
  /** Present so a same-game double can label its confidence honestly — see below. */
  marketType?: string | null;
  /**
   * Settled result, rendered as a chip beside the category. Populated only on
   * the Yesterday view — today and tomorrow leave it null so those days render
   * exactly as they did before this existed. Same chip pattern as Track Record.
   */
  outcome?: string | null;
  /** Set only on Market-Confirmed picks; renders the badge below the pick. */
  marketConfirmation?: MarketConfirmation | null;
  confidence: number | null;
  reasoning: string;
  matchPreview?: string | null;
  locked?: boolean;
  /** Chosen by the server's access decision; missing keeps the paid default. */
  unlockHref?: "/register" | "/pricing";
  /** The match's final score, stored when the tip settles. */
  finalHomeScore?: number | null;
  finalAwayScore?: number | null;
  leagueApiId?: number | null;
  leagueName?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  /** API-Football team ids; when present, each team name shows its crest. */
  homeTeamApiId?: number | null;
  awayTeamApiId?: number | null;
  kickoff?: string | Date | null;
  /**
   * VIP / Premium feeds only, for a reader who can view them (set by the feed
   * page after its entitlement check): status, price and its provenance,
   * publication time and why the pick is there. Never set on a locked row.
   */
  paid?: PaidCardDetail | null;
  correctScore?: {pick:string;score:string}|null;
  fixture?: {
    kickoff: string | Date;
    league: { name: string };
    homeTeam: { name: string };
    awayTeam: { name: string };
  } | null;
};

export const catStyles: Record<string, string> = {
  FEATURED: "bg-brand/20 text-brand",
  GENIUS: "bg-blue-500/20 text-blue-300",
  TODAY: "bg-emerald-500/20 text-emerald-300",
  BANKER: "bg-orange-500/20 text-orange-300",
  VIP: "bg-yellow-500/20 text-yellow-300",
  PREMIUM: "bg-purple-500/20 text-purple-300",
};

/**
 * `hideMatchHeader` drops the league + "Home vs Away" block for callers where
 * every card on the page is the same fixture and the header would repeat —
 * the match page. Everywhere else it stays on.
 */
export function PredictionCard({
  p,
  hideMatchHeader = false,
  reasoningExcerpt = false,
}: {
  p: PredictionRow;
  hideMatchHeader?: boolean;
  /** Collapse the reasoning to its opening sentence or two, with a "Show full reasoning" control (team pages). */
  reasoningExcerpt?: boolean;
}) {
  const home = p.homeTeam ?? p.fixture?.homeTeam.name;
  const away = p.awayTeam ?? p.fixture?.awayTeam.name;
  const kickoff = p.kickoff ?? p.fixture?.kickoff;
  // The card's way in to the full prediction. Not on the match page itself
  // (hideMatchHeader), where the reader is already there.
  const matchSlugValue = !hideMatchHeader && home ? matchSlug({ homeTeam: home, awayTeam: away, kickoff }) : null;
  const leagueName = p.leagueName ?? p.fixture?.league.name;

  const isDouble = p.marketType === "SAME_GAME_DOUBLE";
  const hasConfidence = SHOW_PUBLIC_CONFIDENCE && p.confidence !== null && p.confidence !== undefined;

  return (
    <article className="flex flex-col gap-4 rounded-3xl border border-brand-border bg-brand-card p-5">
      {/* Category and result as coloured small caps, never as tinted pills. */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3 text-[11px] font-black uppercase tracking-[0.14em]">
          <span className={textTone(catStyles[p.category] ?? "text-gray-400")}>{categoryChipLabel(p.category)}</span>
          {p.outcome && p.outcome !== "PENDING" && (
            <span className={textTone(OUTCOME_STYLES[p.outcome] ?? "text-gray-400")}>{p.outcome}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {kickoff && !hideMatchHeader && (
            <span className="text-xs font-semibold tabular-nums text-gray-400">
              {kickoffLabel(kickoff)}
            </span>
          )}
          {/* Save is offered only on a pick the reader can see: the API
              refuses a locked one anyway, and a bookmark icon on a padlocked
              card would promise something it cannot keep. */}
          {!p.locked && <SavePredictionButton predictionId={p.id} source={hideMatchHeader ? "match" : "card"} className="-my-2 -mr-2" />}
        </div>
      </div>
      {!hideMatchHeader && (home || leagueName) && (
        <div className="space-y-1.5">
          {leagueName && (
            <Link href={competitionPredictionsHref(p.leagueApiId, leagueSlug(leagueName, p.leagueApiId))} className="hover:underline">
              <LeagueBadge leagueApiId={p.leagueApiId} leagueName={leagueName} />
            </Link>
          )}
          {!leagueName && <LeagueBadge leagueApiId={p.leagueApiId} leagueName={leagueName} />}
          {home && (
            // Teams on the left, the score opposite them once the match has
            // started, as a row on the Livescores page. Before kickoff the
            // score renders nothing and the teams keep the full width.
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 text-lg font-black leading-snug tracking-tight text-gray-100">
                <MatchLink homeTeam={home} awayTeam={away} kickoff={kickoff} homeTeamApiId={p.homeTeamApiId} awayTeamApiId={p.awayTeamApiId} />
              </div>
              <div className="shrink-0">
                <ScoreCell
                  homeTeamApiId={p.homeTeamApiId}
                  awayTeamApiId={p.awayTeamApiId}
                  kickoff={kickoff}
                  finalHomeScore={p.finalHomeScore}
                  finalAwayScore={p.finalAwayScore}
                  align="right"
                  size="lg"
                  hideWhenEmpty
                />
              </div>
            </div>
          )}
        </div>
      )}
      {/* The pick, set like the match page's verdict: market small, pick large,
          confidence as a big numeral. */}
      <div className="rounded-2xl bg-brand-bg/70 p-4 ring-1 ring-brand-border">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-gray-500">{p.locked ? "Market" : p.correctScore ? `Main tip · ${p.market}` : p.market}</div>
            <div className="mt-1 flex items-center gap-1.5 break-words text-xl font-black leading-tight text-brand">
              {p.locked ? <><Lock size={16} /> Locked</> : p.pick}
            </div>
          </div>
          {hasConfidence && (
            <div className="shrink-0 text-right">
              <div className="text-2xl font-black leading-none tabular-nums text-gray-100">
                {p.confidence}
                <span className="text-sm text-gray-500">%</span>
              </div>
              {/*
                A same-game double's number is a CEILING, not an estimate.
                P(A and B) <= min(P(A), P(B)) holds under any correlation, so
                "no better than" is a true statement where a bare "Confidence"
                would read as a joint probability we have not computed and could
                not honestly compute — the legs are correlated. See
                comboConfidenceCeiling in src/lib/sameGameDouble.ts.
              */}
              <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-gray-500">
                {isDouble ? "Both must land · no better than" : "Confidence"}
              </div>
            </div>
          )}
        </div>
        {hasConfidence && (
          <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-brand-border" aria-hidden>
            <div className="h-full rounded-full bg-brand" style={{ width: `${p.confidence}%` }} />
          </div>
        )}
      </div>
      {/* Below the pick, above the reasoning: the badge qualifies the number
          before it is relied on. Locked rows never reach here — a reader who
          cannot see the pick is not shown its evidence. */}
      {/* Hybrid correct-score display (Voclain, 31 Dec 2026): the main tip
          is labelled as such above, and the scoreline sits in its own
          right-hand block captioned "predicted score" — an extra pick, not
          part of the main tip and not a condition of it winning. Narrow
          cards stack it as one plain line so long team names keep their
          width. No scoreline confidence here: a low exact-score percentage
          beside the main tip's invites comparing two different markets;
          it belongs on the Correct Score hub and match page. */}
      {p.correctScore && !p.locked && (
        <div className="rounded-xl bg-brand-bg/50 px-3 py-2 ring-1 ring-brand-border">
          <div className="text-xs font-semibold text-gray-400 sm:hidden">
            Extra pick · Correct score{" "}
            <span className="font-black text-gray-100">{p.correctScore.score.replace("-", "–")}</span>
          </div>
          <div className="hidden items-center justify-between gap-3 sm:flex">
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-gray-500">Extra pick</div>
              <div className="mt-0.5 text-sm font-bold text-gray-200">Correct score</div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-lg font-black leading-none tabular-nums text-gray-100">{p.correctScore.score.replace("-", "–")}</div>
              <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-gray-500">Predicted score</div>
            </div>
          </div>
        </div>
      )}
      {p.paid && !p.locked && <PaidDetails paid={p.paid} />}
      {p.marketConfirmation && !p.locked && <MarketConfirmedBadge confirmation={badgeConfirmation(p.marketConfirmation)} />}
      {/*
        Prose, not a raw <p>. Prose splits blank-line paragraphs and strips
        any markdown markers in the stored text. Without it a combo's leg
        heading printed literally as **Under 2.5 Goals** on the live card:
        every published combo carried them. Routing through Prose fixes the
        already-stored rows too, so no backfill is needed. Nothing in this
        app renders markdown by design - see src/components/Prose.tsx.
      */}
      {/* No coach is on hand here, so any sentence naming a manager is dropped
          rather than risk a stale one (src/lib/ai/staffClaims.ts). */}
      {reasoningExcerpt ? <ReasoningExcerpt text={stripUnsupportedStaff(p.reasoning, { coaches: [], teams: [p.homeTeam, p.awayTeam] })} /> : <Prose text={stripUnsupportedStaff(p.reasoning, { coaches: [], teams: [p.homeTeam, p.awayTeam] })} />}
      {matchSlugValue && !p.locked && (
        <Link
          href={`/predictions/match/${matchSlugValue}`}
          className="mt-auto inline-flex items-center gap-1 self-start text-sm font-bold text-brand hover:underline"
        >
          Full prediction <ChevronRight aria-hidden className="h-4 w-4" />
        </Link>
      )}
      {p.locked && (
        <Link href={p.unlockHref ?? "/pricing"} className="flex items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-black text-on-brand transition hover:bg-brand-dark">
          {p.unlockHref === "/register" ? "Sign up free to unlock" : "Upgrade to unlock"}
        </Link>
      )}
    </article>
  );
}

/**
 * Only the fields the badge renders. MarketConfirmedBadge is a client
 * component, so whatever it is handed is serialised into the page; the stored
 * confirmation also carries internal assessment fields (entry value record,
 * experimental expected value) that must never reach a reader.
 */
export function badgeConfirmation(mc: MarketConfirmation): MarketConfirmation {
  return {
    modelProbability: mc.modelProbability,
    marketProbability: mc.marketProbability ?? null,
    gapPP: mc.gapPP ?? null,
    bookmakers: mc.bookmakers ?? null,
    market: mc.market ?? null,
    value: mc.value ?? null,
    quoteFetchedAt: mc.quoteFetchedAt ?? null,
  };
}

const STATUS_TONE: Record<string, string> = {
  WON: "text-emerald-300",
  LOST: "text-red-300",
  VOID: "text-gray-300",
  LIVE: "text-brand",
  UPCOMING: "text-gray-300",
  AWAITING_RESULT: "text-gray-400",
};

const PRICE_LABEL: Record<string, string> = {
  entry: "Price when published",
  // Neither claims more than the data says. "current" is the latest cached
  // quote from before kickoff, with its own timestamp beside it; nothing
  // establishes that it is live now, so it is not called "now". "closing" is
  // the last cached quote before kickoff, which need not be the closing line.
  current: "Latest quote",
  closing: "Last quote before kickoff",
};

/** Status, price and its provenance, publication time and the reason the pick is in the feed. */
function PaidDetails({ paid: raw }: { paid: PaidCardDetail }) {
  // A price that is not a valid decimal quote is shown as unavailable, never as a number.
  const paid = raw.price && validOdds(raw.price.odds) === null ? { ...raw, price: null } : raw;
  return (
    <div className="space-y-3 text-sm">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        {paid.statusLabel && (
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-[0.14em] text-gray-500">Status</dt>
            <dd className={`mt-0.5 font-black ${STATUS_TONE[paid.status ?? ""] ?? "text-gray-300"}`}>{paid.statusLabel}</dd>
          </div>
        )}
        <div>
          <dt className="text-[10px] font-bold uppercase tracking-[0.14em] text-gray-500">{paid.price ? PRICE_LABEL[paid.price.kind] : "Price"}</dt>
          <dd className="mt-0.5 font-black tabular-nums text-gray-100">
            {paid.price ? (
              <>
                <OddsFigure value={paid.price.odds} />
                <span className="ml-1 text-xs font-semibold text-gray-500">
                  median{paid.price.bookmakers ? ` of ${paid.price.bookmakers} books` : ""}{paid.price.at && paid.price.kind !== "entry" ? ` · ${kickoffLabel(paid.price.at)}` : ""}
                </span>
              </>
            ) : (
              <span className="text-xs font-semibold text-gray-500">No bookmaker quote for this market</span>
            )}
          </dd>
        </div>
        {paid.publishedAt && (
          <div>
            <dt className="text-[10px] font-bold uppercase tracking-[0.14em] text-gray-500">Published</dt>
            <dd className="mt-0.5 font-semibold tabular-nums text-gray-300">{kickoffLabel(paid.publishedAt)}</dd>
          </div>
        )}
      </dl>
      <p className="text-xs leading-relaxed text-gray-400">{paid.reason}</p>
    </div>
  );
}
