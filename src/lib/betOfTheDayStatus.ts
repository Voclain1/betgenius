/**
 * Whether the tagged Bet of the Day is still a live recommendation.
 *
 * The BET_OF_THE_DAY tag stays on its pick after kickoff and after settlement.
 * That is deliberate: the row, its outcome and its tag are the history the
 * track record is built from, and nothing here deletes or untags anything.
 * The tag moves only when the next selection is made (setBetOfTheDay).
 *
 * What changes is where the pick may be SHOWN AS CURRENT. The homepage slot
 * presents it as today's recommendation, so it renders only while this
 * returns "LIVE". The dedicated page shows the other states as history,
 * never as an active tip.
 *
 * Pure and React-free so scripts/check-betofday-lifecycle.ts can assert it.
 */
import { lagosDateKey } from "@/lib/lagosDate";
export type BetOfTheDayState = "LIVE" | "STARTED" | "SETTLED" | "WITHDRAWN";

export function betOfTheDayState(
  row: { outcome: string; kickoff: Date | null; status?: string },
  now: Date = new Date(),
): BetOfTheDayState {
  if (row.status !== undefined && row.status !== "PUBLISHED") return "WITHDRAWN";
  if (row.outcome !== "PENDING") return "SETTLED";
  // No kickoff means it cannot be shown as upcoming either.
  if (!row.kickoff || new Date(row.kickoff).getTime() <= now.getTime()) return "STARTED";
  return "LIVE";
}

/** Kicks off on the current Lagos day. The Bet of the Day is TODAY's pick. */
export function kicksOffToday(row: { kickoff: Date | null }, now: Date = new Date()): boolean {
  return !!row.kickoff && lagosDateKey(row.kickoff) === lagosDateKey(now);
}

export function isCurrentBetOfTheDay(row: { outcome: string; kickoff: Date | null; status?: string }, now: Date = new Date()) {
  // Today's pick only: a tagged row for tomorrow is not today's Bet of the Day.
  return betOfTheDayState(row, now) === "LIVE" && kicksOffToday(row, now);
}

/**
 * Whether the homepage shows the tagged pick at all.
 *
 * Not only while it is LIVE: through the rest of its kickoff day (Lagos) it
 * stays, in play and then with its result, so a reader who comes back in the
 * evening sees how the day's pick went instead of an empty slot. It leaves when
 * the next pick takes the tag, or at Lagos midnight after its match. A
 * withdrawn pick never shows. The card itself says which state it is in, and
 * offers no price once the match has started.
 */
export function showBetOfTheDayOnHomepage(row: { outcome: string; kickoff: Date | null; status?: string }, now: Date = new Date()): boolean {
  const state = betOfTheDayState(row, now);
  if (state === "WITHDRAWN") return false;
  // Every state, upcoming included, is limited to today's kickoff.
  return kicksOffToday(row, now);
}

/**
 * Choose the row to present if legacy/corrupt data ever leaves more than one
 * BET_OF_THE_DAY tag behind. The single-slot writer should prevent this, but
 * an unordered findFirst made the dedicated page able to keep showing an old
 * settled pick while today's pick was already tagged and visible elsewhere.
 * Preference: today's live pick, then today's started/settled pick, then the
 * nearest future pick, then the latest past pick.
 */
export function chooseBetOfTheDayRow<T extends { outcome: string; kickoff: Date | null; status?: string }>(rows: T[], now: Date = new Date()): T | null {
  const rank = (row: T) => {
    const state = betOfTheDayState(row, now);
    if (state === "LIVE" && kicksOffToday(row, now)) return 0;
    if (state !== "WITHDRAWN" && kicksOffToday(row, now)) return 1;
    if (state === "LIVE") return 2;
    if (state !== "WITHDRAWN") return 3;
    return 4;
  };
  return [...rows].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank) return byRank;
    const ak = a.kickoff ? new Date(a.kickoff).getTime() : 0;
    const bk = b.kickoff ? new Date(b.kickoff).getTime() : 0;
    // Future picks: nearest first. Past/today history: latest first.
    return rank(a) === 2 ? ak - bk : bk - ak;
  })[0] ?? null;
}
