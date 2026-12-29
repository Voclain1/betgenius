/**
 * The correct-score companion: one exact scoreline produced by the same
 * analysis call as a fixture's primary pick and stored in that row's
 * analysisJson (src/lib/predictionAnalysis.ts), never as its own Prediction
 * row. Its result never changes the main tip's outcome, settlement or the
 * track record.
 *
 * This module is the pure half: consistency against the primary pick and the
 * over/under call, and mapping published free rows into the row shape the
 * Correct Score hub renders. The database read lives in
 * src/lib/marketPredictions.ts.
 */
import { sanitizeCorrectScore, storedCorrectScore, type CorrectScoreField } from "@/lib/predictionAnalysis";
import { isFreeTierRow } from "@/lib/marketHubs";
import { isPaidOnlyProvenance } from "@/lib/paidOnly";

export type { CorrectScoreField };

/** Display-only companion for the Today/Featured column. */
export type CorrectScoreCompanion = { pick: string; score: string };

export function companionKey(r: {
  fixtureApiId?: number | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  kickoff?: string | Date | null;
  fixture?: { homeTeam?: { name?: string | null } | null; awayTeam?: { name?: string | null } | null; kickoff?: string | Date | null } | null;
}): string | null {
  if (r.fixtureApiId) return `api:${r.fixtureApiId}`;
  const h = r.homeTeam ?? r.fixture?.homeTeam?.name;
  const a = r.awayTeam ?? r.fixture?.awayTeam?.name;
  const k = r.kickoff ?? r.fixture?.kickoff;
  if (!h || !a || !k) return null;
  const day = new Date(k);
  if (Number.isNaN(day.getTime())) return null;
  return `name:${h.toLowerCase()}|${a.toLowerCase()}|${day.toISOString().slice(0, 10)}`;
}

export function scoreLabel(selection: unknown, pick: string): string {
  const s = selection as { home?: unknown; away?: unknown } | null;
  return Number.isInteger(s?.home) && Number.isInteger(s?.away) ? `${s?.home}-${s?.away}` : pick;
}

/** The primary pick a companion has to agree with. */
export type CompanionPrimary = {
  marketType?: string | null;
  selection?: unknown;
  overUnderLine?: number | null;
  overUnderDirection?: string | null;
  ouLine?: number | null;
  ouDirection?: string | null;
};

const resultOf = (home: number, away: number) => (home > away ? "HOME" : home < away ? "AWAY" : "DRAW");

function totalAgrees(total: number, line: unknown, direction: unknown): boolean {
  if (typeof line !== "number" || !Number.isFinite(line)) return true;
  if (direction === "OVER") return total > line;
  if (direction === "UNDER") return total < line;
  return true;
}

/**
 * Does this scoreline agree with the primary pick and its over/under call?
 *
 * Only what a final score actually determines is checked: a WIN_EITHER_HALF
 * pick can land on almost any scoreline, and HT_FT is checked on its
 * full-time half alone. Anything unknown (OTHER, a malformed selection) is
 * not agreement — the companion is dropped rather than shown beside a pick
 * it may contradict.
 */
export function correctScoreAgreesWith(field: CorrectScoreField, primary: CompanionPrimary): boolean {
  const { home, away } = field;
  const total = home + away;
  if (!totalAgrees(total, primary.overUnderLine ?? primary.ouLine, primary.overUnderDirection ?? primary.ouDirection)) return false;
  const sel = (primary.selection ?? {}) as Record<string, unknown>;
  switch (primary.marketType) {
    case "MATCH_WINNER":
      return sel.value === resultOf(home, away);
    case "DOUBLE_CHANCE": {
      const r = resultOf(home, away);
      return sel.value === "HOME_OR_DRAW" ? r !== "AWAY"
        : sel.value === "AWAY_OR_DRAW" ? r !== "HOME"
        : sel.value === "HOME_OR_AWAY" ? r !== "DRAW"
        : false;
    }
    case "DRAW_NO_BET":
      return sel.value === "HOME" ? home >= away : sel.value === "AWAY" ? away >= home : false;
    case "OVER_UNDER":
      return totalAgrees(total, sel.line, sel.direction) && typeof sel.line === "number";
    case "BTTS":
      return sel.value === "YES" ? home > 0 && away > 0 : sel.value === "NO" ? home === 0 || away === 0 : false;
    case "CORRECT_SCORE":
      return sel.home === home && sel.away === away;
    case "TEAM_TOTAL": {
      const goals = sel.side === "HOME" ? home : sel.side === "AWAY" ? away : null;
      return goals !== null && typeof sel.line === "number" && totalAgrees(goals, sel.line, sel.direction);
    }
    case "HT_FT":
      return sel.ft === resultOf(home, away);
    case "WIN_EITHER_HALF":
      // A final score alone neither proves nor contradicts a half won.
      return sel.value === "HOME" || sel.value === "AWAY";
    case "EUROPEAN_HANDICAP": {
      if (typeof sel.line !== "number" || !Number.isFinite(sel.line)) return false;
      return sel.value === resultOf(home + sel.line, away);
    }
    default:
      return false;
  }
}

/**
 * The companion as it may be stored/shown beside these primaries, or null.
 * Malformed, missing or contradicting any persisted primary: dropped whole,
 * never repaired, and the primary pick is untouched either way.
 */
export function usableCorrectScore(raw: unknown, primaries: readonly CompanionPrimary[]): CorrectScoreField | null {
  const field = sanitizeCorrectScore(raw);
  if (!field || primaries.length === 0) return null;
  return primaries.every((p) => correctScoreAgreesWith(field, p)) ? field : null;
}

/** Settled outcome of a companion once the final score is stored; PENDING until then. */
export function correctScoreOutcome(
  field: Pick<CorrectScoreField, "home" | "away">,
  finalHomeScore: number | null | undefined,
  finalAwayScore: number | null | undefined,
): "WON" | "LOST" | "PENDING" {
  if (!Number.isInteger(finalHomeScore) || !Number.isInteger(finalAwayScore)) return "PENDING";
  return field.home === finalHomeScore && field.away === finalAwayScore ? "WON" : "LOST";
}

/** A published row as the hub mapper reads it. Extra fields pass through. */
export type CompanionSourceRow = {
  id: string;
  category?: string | null;
  categories?: ReadonlyArray<{ category: string }>;
  provenance?: string | null;
  marketType: string;
  selection?: unknown;
  market?: string;
  pick?: string;
  confidence: number;
  outcome?: string;
  reasoning?: string;
  odds?: number | null;
  ouLine?: number | null;
  ouDirection?: string | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  fixtureApiId?: number | null;
  kickoff?: string | Date | null;
  finalHomeScore?: number | null;
  finalAwayScore?: number | null;
  analysisJson?: unknown;
  publishedAt?: string | Date | null;
  createdAt?: string | Date | null;
  fixture?: { homeTeam?: { name?: string | null } | null; awayTeam?: { name?: string | null } | null; kickoff?: string | Date | null } | null;
};

const isComboLeg = (r: CompanionSourceRow) =>
  r.marketType !== "SAME_GAME_DOUBLE" && (r.categories ?? []).some((c) => c.category === "SAME_GAME_DOUBLE");

/**
 * Which row speaks for a fixture when several carry a companion: a real
 * CORRECT_SCORE row first (hand-entered picks still count), then an ordinary
 * standalone pick over the dedicated Goals pass (whose companion only had to
 * agree with a goals call), then the freshest analysis.
 */
function sourceRank(r: CompanionSourceRow): number {
  if (r.marketType === "CORRECT_SCORE") return 0;
  if (r.provenance === "GOALS_GENERATED") return 2;
  return 1;
}

const timeOf = (v: string | Date | null | undefined) => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

/**
 * Published free rows -> Correct Score hub rows, one per fixture.
 *
 * Paid rows never surface: VIP/Premium-tagged and paid-only-provenance rows
 * are excluded here as well as in the query, so no caller can widen it.
 * Hidden combo legs and combo rows are not sources. The mapped row keeps the
 * source row's identity, fixture, preview and over/under call, and replaces
 * market/pick/confidence/reasoning/outcome with the companion's own; odds are
 * cleared because the primary's price is not a price for the scoreline.
 * analysisJson is stripped of the companion so a locked (Banker) hub row
 * cannot leak the scoreline through its payload.
 */
export function mapCorrectScoreRows<T extends CompanionSourceRow>(rows: readonly T[]): T[] {
  const byFixture = new Map<string, { row: T; field: CorrectScoreField }>();
  for (const row of rows) {
    if (!isFreeTierRow(row) || isPaidOnlyProvenance(row.provenance)) continue;
    if (row.marketType === "SAME_GAME_DOUBLE" || row.marketType === "OTHER" || isComboLeg(row)) continue;
    // A hand-entered CORRECT_SCORE row is already the pick: its own
    // confidence and reasoning stand as entered, uncapped by companion rules.
    const sel = row.selection as { home?: unknown; away?: unknown } | null;
    const field: CorrectScoreField | null = row.marketType === "CORRECT_SCORE"
      ? Number.isInteger(sel?.home) && Number.isInteger(sel?.away) && row.reasoning?.trim()
        ? { home: sel?.home as number, away: sel?.away as number, confidence: row.confidence, reasoning: row.reasoning }
        : null
      : usableCorrectScore(storedCorrectScore(row.analysisJson), [row]);
    if (!field) continue;
    const key = companionKey(row) ?? `row:${row.id}`;
    const current = byFixture.get(key);
    const better = !current
      || sourceRank(row) < sourceRank(current.row)
      || (sourceRank(row) === sourceRank(current.row)
        && (timeOf(row.publishedAt ?? row.createdAt) > timeOf(current.row.publishedAt ?? current.row.createdAt)
          || (timeOf(row.publishedAt ?? row.createdAt) === timeOf(current.row.publishedAt ?? current.row.createdAt)
            && row.id.localeCompare(current.row.id) < 0)));
    if (better) byFixture.set(key, { row, field });
  }
  return [...byFixture.values()].map(({ row, field }) => {
    const home = row.homeTeam ?? row.fixture?.homeTeam?.name ?? "Home";
    const away = row.awayTeam ?? row.fixture?.awayTeam?.name ?? "Away";
    const analysis = row.analysisJson as { v?: unknown; keyFactors?: unknown } | null;
    return {
      ...row,
      marketType: "CORRECT_SCORE",
      selection: { home: field.home, away: field.away },
      market: "Correct Score",
      pick: `${home} ${field.home}-${field.away} ${away}`,
      confidence: field.confidence,
      reasoning: field.reasoning,
      odds: null,
      outcome: correctScoreOutcome(field, row.finalHomeScore, row.finalAwayScore),
      analysisJson: analysis && analysis.v === 1 && Array.isArray(analysis.keyFactors)
        ? { v: 1, keyFactors: analysis.keyFactors }
        : null,
    } as T;
  });
}

/** Fixture -> companion for the Today/Featured column, from mapped hub rows. */
export function companionMap(rows: readonly CompanionSourceRow[]): Map<string, CorrectScoreCompanion> {
  const map = new Map<string, CorrectScoreCompanion>();
  for (const r of rows) {
    const k = companionKey(r);
    if (k && !map.has(k)) map.set(k, { pick: r.pick ?? "", score: scoreLabel(r.selection, r.pick ?? "") });
  }
  return map;
}
