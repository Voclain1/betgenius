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
import { fixtureKeys } from "@/lib/fixtureIdentity";

export type { CorrectScoreField };

/** Display-only companion for the Today/Featured column. */
export type CorrectScoreCompanion = { pick: string; score: string };

export type CompanionIdentityRow = {
  id?: string;
  fixtureApiId?: number | null;
  homeTeamApiId?: number | null;
  awayTeamApiId?: number | null;
  homeTeam?: string | null;
  awayTeam?: string | null;
  kickoff?: string | Date | null;
  fixture?: {
    homeTeam?: { name?: string | null; apiId?: number | null } | null;
    awayTeam?: { name?: string | null; apiId?: number | null } | null;
    kickoff?: string | Date | null;
  } | null;
};

/** Lagos calendar day (WAT is UTC+1, no DST) for a kickoff, or "" if unknown. */
function lagosDay(k: string | Date | null | undefined): string {
  if (!k) return "";
  const t = new Date(k).getTime();
  return Number.isFinite(t) ? new Date(t + 60 * 60 * 1000).toISOString().slice(0, 10) : "";
}

/**
 * Every identity key a row is known by — provider fixture id, team-id pair
 * and normalised team-name pair (src/lib/fixtureIdentity.ts) — with the
 * team keys scoped to the Lagos kickoff day. Two rows are the same match
 * when they share ANY key: keying on fixtureApiId alone split one match
 * into two hub rows when one row had the id resolved and another did not
 * (The New Saints vs Holywell showed both 3-0 and 7-0 on 31 Dec 2026).
 * The fixture id needs no day: it names one fixture even if rescheduled,
 * and a kickoff recorded an hour out still lands on the same Lagos day.
 */
export function companionKeys(r: CompanionIdentityRow): string[] {
  const day = lagosDay(r.kickoff ?? r.fixture?.kickoff);
  return fixtureKeys({
    id: r.id ?? "",
    fixtureApiId: r.fixtureApiId,
    homeTeamApiId: r.homeTeamApiId ?? r.fixture?.homeTeam?.apiId,
    awayTeamApiId: r.awayTeamApiId ?? r.fixture?.awayTeam?.apiId,
    homeTeam: r.homeTeam ?? r.fixture?.homeTeam?.name,
    awayTeam: r.awayTeam ?? r.fixture?.awayTeam?.name,
  })
    .filter((k) => k !== "row:")
    .map((k) => (k.startsWith("fx:") || k.startsWith("row:") || !day ? k : `${k}@${day}`));
}

/** First identity key, for callers that only need one. Prefer companionKeys. */
export function companionKey(r: CompanionIdentityRow): string | null {
  return companionKeys(r)[0] ?? null;
}

/** The companion for a row, matched on any identity the row carries. */
export function lookupCompanion(
  map: ReadonlyMap<string, CorrectScoreCompanion>,
  r: CompanionIdentityRow,
): CorrectScoreCompanion | null {
  for (const k of companionKeys(r)) {
    const hit = map.get(k);
    if (hit) return hit;
  }
  return null;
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
 * Most total goals a companion may carry. Above this the scoreline is not a
 * reading of the match, it is arithmetic forced by an extreme over/under
 * call (Over 6.5 + BTTS No can only be satisfied by 7-0 or wider, at a
 * stated 7% on 31 Dec 2026). Such a companion is dropped whole; the
 * primary pick and its over/under call stand untouched. Hand-entered
 * CORRECT_SCORE rows are exempt — an admin entered that scoreline on
 * purpose (see mapCorrectScoreRows).
 */
export const CORRECT_SCORE_MAX_TOTAL_GOALS = 5;

/**
 * The companion as it may be stored/shown beside these primaries, or null.
 * Malformed, missing, absurd (over the total-goals cap) or contradicting
 * any persisted primary: dropped whole, never repaired, and the primary
 * pick is untouched either way.
 */
export function usableCorrectScore(raw: unknown, primaries: readonly CompanionPrimary[]): CorrectScoreField | null {
  const field = sanitizeCorrectScore(raw);
  if (!field || primaries.length === 0) return null;
  if (field.home + field.away > CORRECT_SCORE_MAX_TOTAL_GOALS) return null;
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
  homeTeamApiId?: number | null;
  awayTeamApiId?: number | null;
  fixtureApiId?: number | null;
  kickoff?: string | Date | null;
  finalHomeScore?: number | null;
  finalAwayScore?: number | null;
  analysisJson?: unknown;
  publishedAt?: string | Date | null;
  createdAt?: string | Date | null;
  fixture?: {
    homeTeam?: { name?: string | null; apiId?: number | null } | null;
    awayTeam?: { name?: string | null; apiId?: number | null } | null;
    kickoff?: string | Date | null;
  } | null;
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
  const candidates: Array<{ row: T; field: CorrectScoreField }> = [];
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
    candidates.push({ row, field });
  }
  // One hub row per match, matched on ANY shared identity (fixture id,
  // team-id pair, normalised names + Lagos day) via union-find, mirroring
  // strongestPerFixture: a row with fixtureApiId resolved and a row without
  // are still one match, so their companions cannot both surface.
  const parent = candidates.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const keyOwner = new Map<string, number>();
  candidates.forEach(({ row }, i) => {
    for (const key of companionKeys(row)) {
      const owner = keyOwner.get(key);
      if (owner === undefined) keyOwner.set(key, i);
      else parent[find(i)] = find(owner);
    }
  });
  const better = (a: T, b: T) =>
    sourceRank(a) < sourceRank(b)
    || (sourceRank(a) === sourceRank(b)
      && (timeOf(a.publishedAt ?? a.createdAt) > timeOf(b.publishedAt ?? b.createdAt)
        || (timeOf(a.publishedAt ?? a.createdAt) === timeOf(b.publishedAt ?? b.createdAt)
          && a.id.localeCompare(b.id) < 0)));
  const winner = new Map<number, number>();
  candidates.forEach(({ row }, i) => {
    const root = find(i);
    const cur = winner.get(root);
    if (cur === undefined || better(row, candidates[cur].row)) winner.set(root, i);
  });
  const winners = new Set(winner.values());
  return candidates.filter((_, i) => winners.has(i)).map(({ row, field }) => {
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

/**
 * Fixture -> companion for the Today/Featured column, from mapped hub rows.
 * Registered under every identity key the hub row carries, so a feed row
 * known only by team names still finds a companion sourced from a row that
 * had its fixture id resolved (and vice versa). Read with lookupCompanion.
 */
export function companionMap(rows: readonly CompanionSourceRow[]): Map<string, CorrectScoreCompanion> {
  const map = new Map<string, CorrectScoreCompanion>();
  for (const r of rows) {
    const value = { pick: r.pick ?? "", score: scoreLabel(r.selection, r.pick ?? "") };
    for (const k of companionKeys(r)) if (!map.has(k)) map.set(k, value);
  }
  return map;
}
