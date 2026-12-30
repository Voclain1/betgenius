"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Send, X } from "lucide-react";
import { trackEvent } from "@/lib/clientAnalytics";
import { TELEGRAM_CHANNEL_HANDLE, TELEGRAM_CHANNEL_URL } from "@/lib/telegram";
import { isNewSignup, signupUpsellKey } from "@/lib/signupUpsell";
import {
  freeTelegramPromptKey,
  paidTelegramJoinedKey,
  paidTelegramTakeoverKey,
  parseFreeTelegramPromptState,
  recordFreeTelegramJoinClick,
  recordFreeTelegramLater,
  recordFreeTelegramShown,
  serializeFreeTelegramPromptState,
  shouldShowFreeTelegramPrompt,
  shouldShowPaidTelegramBanner,
  type FreeTelegramPromptState,
} from "@/lib/telegramPrompt";
import type { PaidTier } from "@/lib/pricing";

/**
 * Telegram prompts: free half-sheet, paid full-screen, paid banner.
 *
 * ELIGIBILITY IS DECIDED ON THE SERVER and arrives as props (account
 * creation time, paid access, the gated invite) — the same rule as
 * SignupUpsellModal. This file decides only what this device has already
 * been shown, from localStorage keyed by user id. See
 * lib/telegramPrompt.ts for the rules and why "joined" is the member's
 * own confirmation rather than something the app can observe.
 *
 * NOTHING HERE REDIRECTS ANYONE. Every Join is a plain link the member
 * chooses to tap, opening Telegram in a new tab; the dashboard stays
 * exactly where it was. Clicks are tracked (telegram_join_click), joins
 * are not claimed.
 *
 * THE PAID INVITE IS THE EXISTING ONE. There is no per-member single-use
 * invite infrastructure to reuse — no invite creation, storage or join
 * record exists in the codebase — so the paid surfaces reuse the shared
 * PAID_TELEGRAM_INVITE_URL exactly as the dashboard header, payment
 * confirmation and receipt email already do: server-gated to active
 * paid members only, never rendered for free or anonymous visitors, and
 * approval-gated inside Telegram (docs/PAID_TELEGRAM_CHANNEL.md).
 */

const TELEGRAM_BLUE = "bg-[#229ED9] text-white hover:opacity-90";

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Private mode / blocked storage: treated as "nothing stored", the
    // same failure mode as the signup upsell. Worst case is one extra
    // prompt on that browser, never a prompt that can never be cleared
    // in-session.
    return null;
  }
}

function writeStorage(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage blocked — state still holds for this page view */
  }
}

/**
 * Free half-sheet after signup / first dashboard.
 *
 * Waits while the post-signup plan modal is still unanswered, so a new
 * account never faces two stacked prompts; it then appears on a later
 * dashboard visit inside its window. Once, plus at most one reminder
 * seven days later — the state machine in lib/telegramPrompt.ts owns
 * that count, this component only records what actually happened.
 */
export function FreeTelegramSheet({
  userId,
  createdAt,
  paid,
}: {
  userId: string;
  /** ISO string — the User row's creation time, serialised across the server boundary. */
  createdAt: string;
  paid: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [isReminder, setIsReminder] = useState(false);
  const stateRef = useRef<FreeTelegramPromptState>(parseFreeTelegramPromptState(null));

  useEffect(() => {
    const state = parseFreeTelegramPromptState(readStorage(freeTelegramPromptKey(userId)));
    stateRef.current = state;
    // The plan modal is pending only while this account is new enough for
    // it AND it has not been dismissed on this device.
    const upsellPending =
      isNewSignup({ createdAt, tier: null, paid }) && readStorage(signupUpsellKey(userId)) !== "1";
    if (!shouldShowFreeTelegramPrompt({ createdAt, paid, upsellPending, state })) return;
    // A short beat after landing, so the sheet rises over a dashboard the
    // member has actually seen rather than replacing their first paint.
    const timer = setTimeout(() => {
      const shown = recordFreeTelegramShown(stateRef.current);
      stateRef.current = shown;
      writeStorage(freeTelegramPromptKey(userId), serializeFreeTelegramPromptState(shown));
      setIsReminder(state.shows >= 1);
      setOpen(true);
      trackEvent("telegram_prompt_shown", { channel: "free", surface: "signup_sheet", reminder: state.shows >= 1 });
    }, 900);
    return () => clearTimeout(timer);
  }, [userId, createdAt, paid]);

  const later = useCallback(() => {
    const next = recordFreeTelegramLater(stateRef.current);
    stateRef.current = next;
    writeStorage(freeTelegramPromptKey(userId), serializeFreeTelegramPromptState(next));
    trackEvent("telegram_prompt_later", { channel: "free", surface: "signup_sheet", reminder: isReminder });
    setOpen(false);
  }, [userId, isReminder]);

  const joinClicked = useCallback(() => {
    const next = recordFreeTelegramJoinClick(stateRef.current);
    stateRef.current = next;
    writeStorage(freeTelegramPromptKey(userId), serializeFreeTelegramPromptState(next));
    trackEvent("telegram_join_click", { channel: "free", surface: "signup_sheet", reminder: isReminder });
    setOpen(false);
  }, [userId, isReminder]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") later();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, later]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/50 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-labelledby="free-telegram-title">
      <button type="button" aria-label="Later" onClick={later} className="absolute inset-0 h-full w-full cursor-default" tabIndex={-1} />
      <div className="relative max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-brand-border bg-brand-card px-5 pb-6 pt-5 shadow-2xl sm:rounded-3xl sm:px-7 sm:py-7">
        <div className="mx-auto mb-4 h-1.5 w-12 rounded-full bg-brand-border sm:hidden" aria-hidden="true" />
        <div className="flex items-start justify-between gap-3">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#1b7fb8]">Free channel · before 12:30 WAT</p>
          <button type="button" onClick={later} aria-label="Later" className="shrink-0 rounded-md p-1 text-gray-500 hover:bg-brand-bg hover:text-gray-200">
            <X size={18} />
          </button>
        </div>
        <h2 id="free-telegram-title" className="mt-2 text-2xl font-black tracking-tight text-gray-100">
          Get today&apos;s free cards on Telegram
        </h2>
        <p className="mt-2 text-sm leading-6 text-gray-400">
          Genius, Goals, Straight Wins, Banker and Best of the Day — posted on {TELEGRAM_CHANNEL_HANDLE} before
          12:30 WAT. Join free and read them where you already are.
        </p>
        <div className="mt-5 flex flex-col gap-3 sm:flex-row">
          <a
            href={TELEGRAM_CHANNEL_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={joinClicked}
            className={`btn min-w-0 flex-1 justify-center px-5 py-3 text-sm font-bold ${TELEGRAM_BLUE}`}
          >
            <Send size={16} aria-hidden="true" /> Join {TELEGRAM_CHANNEL_HANDLE}
          </a>
          <button type="button" onClick={later} className="btn btn-ghost min-w-0 flex-1 justify-center px-5 py-3 text-sm font-semibold sm:flex-none sm:px-8">
            Later
          </button>
        </div>
        <p className="mt-4 text-xs text-gray-500">Free to join. No pick is guaranteed. 18+.</p>
      </div>
    </div>
  );
}

function PaidChannelBody({ tier }: { tier: PaidTier | null }) {
  return (
    <>
      <p className="text-sm leading-6 text-[#c9d8ce]">
        Gold, Silver and Bronze picks post in the private channel by 9am WAT, with the VIP booking codes in the
        caption.
      </p>
      {tier === "PREMIUM" && (
        <p className="rounded-2xl border border-white/15 bg-white/5 px-4 py-3 text-sm leading-6 text-[#e6f2e9]">
          Your Premium exclusive picks stay here on your dashboard — log in every day to get them. They are not
          posted on Telegram.
        </p>
      )}
    </>
  );
}

/**
 * Persistent paid dashboard banner, until the member confirms they have
 * joined. Rendered only when the server passes an invite, which it does
 * only for active paid access. A Join click is tracked but does not
 * clear it; "I&apos;ve joined" does.
 */
export function PaidTelegramBanner({
  userId,
  tier,
  inviteUrl,
}: {
  userId: string;
  tier: PaidTier;
  inviteUrl: string;
}) {
  const [joined, setJoined] = useState<boolean | null>(null);

  useEffect(() => {
    setJoined(readStorage(paidTelegramJoinedKey(userId)) === "1");
  }, [userId]);

  // Render nothing until this device's state is known, so a member who
  // already confirmed never sees the banner flash.
  if (joined === null) return null;
  if (!shouldShowPaidTelegramBanner({ paid: true, invitePresent: !!inviteUrl, joinedConfirmed: joined })) return null;

  const confirmJoined = () => {
    writeStorage(paidTelegramJoinedKey(userId), "1");
    trackEvent("telegram_joined_confirmed", { channel: "paid", surface: "dashboard_banner", tier });
    setJoined(true);
  };

  return (
    <section aria-label="Join the paid Telegram channel" className="overflow-hidden rounded-3xl border border-[#229ED9]/40 bg-[#071a10] px-5 py-5 text-white shadow-[0_24px_60px_-32px_rgba(34,158,217,0.55)] sm:px-7">
      <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#5db9e8]">Members channel</p>
      <h2 className="mt-1.5 text-xl font-black tracking-tight sm:text-2xl">Your paid picks also post on Telegram</h2>
      <div className="mt-2 max-w-2xl space-y-3">
        <PaidChannelBody tier={tier} />
      </div>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <a
          href={inviteUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => trackEvent("telegram_join_click", { channel: "paid", surface: "dashboard_banner", tier })}
          className={`btn min-w-0 justify-center px-5 py-3 text-sm font-bold ${TELEGRAM_BLUE}`}
        >
          <Send size={16} aria-hidden="true" /> Join BetGenius VIP &amp; Premium
        </a>
        <button type="button" onClick={confirmJoined} className="btn min-w-0 justify-center border border-white/25 px-5 py-3 text-sm font-semibold text-white hover:bg-white/10">
          I&apos;ve joined
        </button>
      </div>
      <p className="mt-3 text-xs text-[#9db3a5]">Please don&apos;t share the invite link. 18+. No pick is guaranteed.</p>
    </section>
  );
}

/**
 * Full-screen paid prompt on the payment-return page, shown only after
 * the server has verified this payment activated (PaymentConfirmation
 * owns that decision; this renders only inside its activated branch and
 * only with the gated invite). Dismissal is stored per payment
 * reference, so refreshing never re-traps the payer; the dashboard
 * banner remains until they confirm they have joined.
 */
export function PaidTelegramTakeover({
  userId,
  tier,
  inviteUrl,
  reference,
}: {
  userId: string;
  tier: PaidTier | null;
  inviteUrl: string;
  reference?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const shownRef = useRef(false);

  useEffect(() => {
    if (readStorage(paidTelegramJoinedKey(userId)) === "1") return;
    if (readStorage(paidTelegramTakeoverKey(userId, reference)) === "1") return;
    setOpen(true);
    if (!shownRef.current) {
      shownRef.current = true;
      trackEvent("telegram_prompt_shown", { channel: "paid", surface: "payment_success", tier: tier ?? "unknown" });
    }
  }, [userId, reference, tier]);

  const dismiss = useCallback(() => {
    writeStorage(paidTelegramTakeoverKey(userId, reference), "1");
    trackEvent("telegram_prompt_later", { channel: "paid", surface: "payment_success", tier: tier ?? "unknown" });
    setOpen(false);
  }, [userId, reference, tier]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, dismiss]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[80] overflow-y-auto bg-[#04120b] text-white" role="dialog" aria-modal="true" aria-labelledby="paid-telegram-title">
      <div className="mx-auto flex min-h-full w-full max-w-lg flex-col justify-center px-5 py-10 sm:px-8">
        <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-[#00c853]">
          Payment received{tier ? ` · ${tier === "PREMIUM" ? "Premium" : "VIP"}` : ""}
        </p>
        <h2 id="paid-telegram-title" className="mt-3 text-3xl font-black tracking-tight sm:text-4xl">
          You&apos;re in. Join the paid channel
        </h2>
        <div className="mt-4 space-y-3">
          <PaidChannelBody tier={tier} />
        </div>
        <a
          href={inviteUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => trackEvent("telegram_join_click", { channel: "paid", surface: "payment_success", tier: tier ?? "unknown" })}
          className={`btn mt-7 w-full min-w-0 justify-center px-5 py-3.5 text-base font-bold ${TELEGRAM_BLUE}`}
        >
          <Send size={18} aria-hidden="true" /> Join BetGenius VIP &amp; Premium
        </a>
        <button type="button" onClick={dismiss} className="btn mt-3 w-full min-w-0 justify-center border border-white/25 px-5 py-3 text-sm font-semibold text-white hover:bg-white/10">
          Continue to my picks
        </button>
        <p className="mt-5 text-center text-xs leading-5 text-[#9db3a5]">
          The same invite is in your receipt email and on your dashboard until you&apos;ve joined. Please
          don&apos;t share it. 18+. No pick is guaranteed.
        </p>
      </div>
    </div>
  );
}
