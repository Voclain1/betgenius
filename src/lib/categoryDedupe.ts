/**
 * One pick per match inside a single category feed (owner direction,
 * 21 Dec 2026). Galatasaray to win beside Galatasaray or Draw on the same
 * page is padding: the weaker call cannibalises the stronger and the feed
 * reads indecisive. The same match may still appear in DIFFERENT
 * categories (Genius vs Goals) — this collapse is per feed, applied by
 * each feed to its own rows.
 *
 * Display/API layer only: published rows are never deleted or rewritten
 * (immutability), existing duplicates simply stop surfacing together.
 * Curation also selects one per fixture (geniusCuration.selectCuratedIds)
 * so new duplicates are not tagged into a feed in the first place.
 *
 * Strongest wins, in this order:
 *   1. highest provider-calibrated confidence (paidConfidenceCalibration:
 *      Claude raw 68 counts as the Gemini-scale 75 it corresponds to);
 *   2. market-confirmed before unconfirmed, then higher market
 *      probability, when a marketConfirmation verdict is stored;
 *   3. highest raw confidence;
 *   4. administrator pin (pinned before unpinned, lower pin first),
 *      demoted last;
 *   5. id, so the result is deterministic.
 *
 * Combo rows (SAME_GAME_DOUBLE) are exempt: a combined selection is a
 * different product from a single pick and neither blocks nor is blocked
 * by one. Hidden combo legs never reach a feed (categoryFeedWhere).
 *
 * Match identity mirrors fixtureIdentity (fixture id, team-id pair,
 * normalised team names; rows are the same match when they share ANY),
 * with the kickoff day added to the team keys so the same pairing on
 * different days of a multi-day feed stays two matches. The provider
 * fixture id needs no day: it names one fixture even if rescheduled.
 */
import { fixtureKeys, type FixtureIdentity } from "@/lib/fixtureIdentity";
import { calibratedPaidConfidence } from "@/lib/paidConfidenceCalibration";

export type DedupeRow = FixtureIdentity & {
  confidence?: number | null;
  marketType?: string | null;
  kickoff?: Date | string | null;
  displayPin?: number | null;
  displayDemoted?: boolean | null;
  marketConfirmation?: unknown;
  /** Recorded model identity ("provider:model"), when the caller loaded it. */
  model?: string | null;
  aiJob?: { model?: string | null } | null;
};

const dayOf = (kickoff: Date | string | null | undefined): string => {
  if (!kickoff) return "";
  const d = kickoff instanceof Date ? kickoff : new Date(kickoff);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10);
};

/** Identity keys for dedupe: fixture id bare, team keys day-scoped. */
export function dedupeKeys(row: DedupeRow): string[] {
  const day = dayOf(row.kickoff);
  return fixtureKeys(row).map((k) => (k.startsWith("fx:") || k.startsWith("row:") ? k : `${k}@${day}`));
}

function marketVerdict(row: DedupeRow): { confirmed: boolean; probability: number } {
  const v = row.marketConfirmation as { confirmed?: unknown; marketProbability?: unknown } | null | undefined;
  if (!v || typeof v !== "object") return { confirmed: false, probability: -1 };
  return {
    confirmed: v.confirmed === true,
    probability: typeof v.marketProbability === "number" && Number.isFinite(v.marketProbability) ? v.marketProbability : -1,
  };
}

/** Negative when `a` is the stronger pick. Total: ends in id. */
export function comparePickStrength(a: DedupeRow, b: DedupeRow): number {
  const cal = (r: DedupeRow) => calibratedPaidConfidence(r.confidence ?? 50, r.model ?? r.aiJob?.model ?? null);
  const ma = marketVerdict(a);
  const mb = marketVerdict(b);
  const pin = (r: DedupeRow) => (r.displayPin != null ? r.displayPin : r.displayDemoted ? 2_000_000 : 1_000_000);
  return (
    cal(b) - cal(a) ||
    Number(mb.confirmed) - Number(ma.confirmed) ||
    mb.probability - ma.probability ||
    (b.confidence ?? 50) - (a.confidence ?? 50) ||
    pin(a) - pin(b) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Collapse each match to its strongest pick, preserving the input order
 * of the winners (callers rank for display first, then collapse).
 * Cross-category duplicates are the caller's separate feeds, untouched.
 */
export function strongestPerFixture<T extends DedupeRow>(rows: readonly T[]): T[] {
  // Union-find over shared identity keys: a row known by fixture id and
  // another known only by team names are still one match.
  const parent = rows.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const keyOwner = new Map<string, number>();
  rows.forEach((row, i) => {
    if (row.marketType === "SAME_GAME_DOUBLE") return;
    for (const key of dedupeKeys(row)) {
      const owner = keyOwner.get(key);
      if (owner === undefined) keyOwner.set(key, i);
      else parent[find(i)] = find(owner);
    }
  });
  const winner = new Map<number, number>();
  rows.forEach((row, i) => {
    if (row.marketType === "SAME_GAME_DOUBLE") return;
    const root = find(i);
    const cur = winner.get(root);
    if (cur === undefined || comparePickStrength(row, rows[cur]) < 0) winner.set(root, i);
  });
  const keep = new Set(winner.values());
  return rows.filter((row, i) => row.marketType === "SAME_GAME_DOUBLE" || keep.has(i));
}
