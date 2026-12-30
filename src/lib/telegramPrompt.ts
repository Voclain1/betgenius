/**
 * Who sees the Telegram prompts, and when they stop.
 *
 * Pure — no DOM, no React, no database — so every rule can be asserted
 * directly (scripts/check-telegram-prompt.ts). The server supplies the
 * facts (account age, paid access, the gated invite), the components own
 * the rendering and localStorage, and this owns the decision. Same shape
 * as lib/signupUpsell.ts, for the same reasons.
 *
 * FREE SHEET: once after signup / first dashboard, then at most ONE
 * reminder seven days later. Tapping Join ends it for good — the click is
 * tracked, but a click is not a join and nothing here claims otherwise.
 * Tapping Later on the reminder ends it too. There is no third showing.
 *
 * The first showing is bounded by account age so shipping this can never
 * sweep the existing free base into a "new signup" prompt: an account
 * older than the window that has never seen the sheet never sees it. The
 * reminder is bounded by the recorded first showing instead, because by
 * definition it lands a week after that.
 *
 * PAID BANNER: persistent on the dashboard until the member says they
 * have joined. Joining happens inside Telegram, which this app cannot
 * observe — there is no per-member invite or join record to read (the
 * paid invite is the one shared, approval-gated link in
 * PAID_TELEGRAM_INVITE_URL, see lib/paidTelegram.ts) — so "joined" is the
 * member's own confirmation, stored per user on this device. A Join click
 * alone does NOT clear the banner: clicking through and not finishing in
 * Telegram is exactly the case the banner exists for.
 *
 * State lives in localStorage keyed by user id, like the signup upsell:
 * a shared browser must not let one person's dismissal silence the next
 * person's prompt, and no schema change is needed. The honest cost is
 * that the state is per device — a member who joins on their phone may
 * still see the banner once on a laptop and clear it with "I've joined".
 */

/** First free showing only inside this window after account creation. */
export const FREE_TELEGRAM_FIRST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** The single reminder lands this long after the first showing. */
export const FREE_TELEGRAM_REMINDER_MS = 7 * 24 * 60 * 60 * 1000;
/** First showing + one reminder. Never a third. */
export const FREE_TELEGRAM_MAX_SHOWS = 2;

export function freeTelegramPromptKey(userId: string) {
  return `betgenius:free-telegram-prompt:${userId}`;
}

export function paidTelegramJoinedKey(userId: string) {
  return `betgenius:paid-telegram-joined:${userId}`;
}

/**
 * Full-screen paid prompt dismissal, keyed by the payment reference so a
 * refresh of the payment-return page never re-traps the payer, while a
 * later renewal payment (a new reference) can show it again. Without a
 * reference it falls back to the user, so it still shows at most once.
 */
export function paidTelegramTakeoverKey(userId: string, reference?: string | null) {
  return `betgenius:paid-telegram-takeover:${reference?.trim() ? reference.trim() : `user:${userId}`}`;
}

export type FreeTelegramPromptState = {
  /** How many times the sheet has actually been shown (0, 1 or 2). */
  shows: number;
  /** Epoch ms of the most recent showing, or null if never shown. */
  lastShownAt: number | null;
  /** Join clicked, or the reminder answered with Later. Ends it. */
  done: boolean;
};

export const FREE_TELEGRAM_FRESH_STATE: FreeTelegramPromptState = {
  shows: 0,
  lastShownAt: null,
  done: false,
};

/** Parse stored state; anything unreadable or malformed reads as fresh. */
export function parseFreeTelegramPromptState(raw: string | null | undefined): FreeTelegramPromptState {
  if (!raw) return { ...FREE_TELEGRAM_FRESH_STATE };
  try {
    const v = JSON.parse(raw) as Partial<FreeTelegramPromptState>;
    const shows = typeof v.shows === "number" && Number.isFinite(v.shows) ? Math.min(Math.max(Math.floor(v.shows), 0), FREE_TELEGRAM_MAX_SHOWS) : 0;
    const lastShownAt = typeof v.lastShownAt === "number" && Number.isFinite(v.lastShownAt) && v.lastShownAt > 0 ? v.lastShownAt : null;
    return { shows, lastShownAt, done: v.done === true || shows >= FREE_TELEGRAM_MAX_SHOWS };
  } catch {
    return { ...FREE_TELEGRAM_FRESH_STATE };
  }
}

export function serializeFreeTelegramPromptState(state: FreeTelegramPromptState): string {
  return JSON.stringify(state);
}

export type FreeTelegramPromptFacts = {
  /** The User row's creation time, supplied by the server. */
  createdAt: Date | string | number;
  /** True when the viewer currently holds paid access. Paid members get the paid prompt, never the free one. */
  paid: boolean;
  /**
   * True while the post-signup plan modal is still the thing this new
   * account has to answer. Two prompts stacked on a first dashboard is
   * how both get dismissed unread, so the sheet waits for a later visit.
   */
  upsellPending: boolean;
  state: FreeTelegramPromptState;
  now?: Date | number;
};

export function shouldShowFreeTelegramPrompt(facts: FreeTelegramPromptFacts): boolean {
  if (facts.paid) return false;
  if (facts.upsellPending) return false;
  const { state } = facts;
  if (state.done || state.shows >= FREE_TELEGRAM_MAX_SHOWS) return false;
  const now = facts.now == null ? Date.now() : new Date(facts.now).getTime();
  if (state.shows === 0) {
    const created = new Date(facts.createdAt).getTime();
    if (!Number.isFinite(created)) return false;
    const age = now - created;
    // Clock skew (future createdAt) reads as brand new, as in signupUpsell.
    if (age < 0) return true;
    return age < FREE_TELEGRAM_FIRST_WINDOW_MS;
  }
  // The one reminder: seven days after the first showing, whenever the
  // member next lands on the dashboard. No lastShownAt means the stored
  // state cannot prove a first showing happened, so no reminder either.
  if (state.lastShownAt == null) return false;
  return now - state.lastShownAt >= FREE_TELEGRAM_REMINDER_MS;
}

/** Record a showing. Called when the sheet actually renders, not before. */
export function recordFreeTelegramShown(state: FreeTelegramPromptState, now: number = Date.now()): FreeTelegramPromptState {
  const shows = Math.min(state.shows + 1, FREE_TELEGRAM_MAX_SHOWS);
  return { shows, lastShownAt: now, done: state.done || shows >= FREE_TELEGRAM_MAX_SHOWS };
}

/**
 * Later: on the first showing it schedules the single reminder (the
 * lastShownAt already recorded is what the reminder counts from); on the
 * reminder it ends the prompt. Either way the sheet closes now.
 */
export function recordFreeTelegramLater(state: FreeTelegramPromptState): FreeTelegramPromptState {
  return { ...state, done: state.done || state.shows >= FREE_TELEGRAM_MAX_SHOWS };
}

/** Join clicked: never prompt again. The click is tracked; a join is not claimed. */
export function recordFreeTelegramJoinClick(state: FreeTelegramPromptState): FreeTelegramPromptState {
  return { ...state, done: true };
}

/**
 * The persistent paid dashboard banner. Server facts only: active paid
 * access and a configured invite. `joinedConfirmed` is the member's own
 * "I've joined" on this device — the only join signal that exists.
 */
export function shouldShowPaidTelegramBanner(facts: {
  paid: boolean;
  invitePresent: boolean;
  joinedConfirmed: boolean;
}): boolean {
  return facts.paid && facts.invitePresent && !facts.joinedConfirmed;
}
