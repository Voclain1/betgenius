import { BOOKING_CATEGORIES, bookingCategoryLabel, type BookingBookmaker } from "./bookingCodes";

/**
 * Public booking-code pages (phase 1, 29 Dec 2026): one indexable hub plus
 * one page per bookmaker, refreshed by the daily code workflow. Pure content
 * and helpers only — the database read lives in publicBookingCodes.ts so
 * scripts/check-booking-codes.ts can import this without a database.
 *
 * Hard gating rule: these pages are public, so they show FREE-audience codes
 * only, and never Banker (Banker codes stay behind the free account) and
 * never VIP/Premium codes, not even masked. The filter is applied
 * server-side in the query, never by hiding rows in the browser.
 */
export const PUBLIC_BOOKING_EXCLUDED_CATEGORIES = ["BANKER", "VIP", "PREMIUM"] as const;

/** Categories that may appear on the public pages, in display order.
 *  CORRECT_SCORE is included: when a free Correct Score code is entered it
 *  shows here like any other category. */
export const PUBLIC_BOOKING_CATEGORIES = BOOKING_CATEGORIES.filter(
  (c) => !(PUBLIC_BOOKING_EXCLUDED_CATEGORIES as readonly string[]).includes(c),
);

export type BookmakerPage = {
  slug: string;
  id: BookingBookmaker;
  name: string;
  /** Evergreen load steps for this bookmaker — the substance that keeps the
   *  page useful and indexable on a day with no live code. */
  loadSteps: string[];
  loadNote: string;
};

export const BOOKMAKER_PAGES: BookmakerPage[] = [
  {
    slug: "sportybet",
    id: "SPORTYBET",
    name: "SportyBet",
    loadSteps: [
      "Open SportyBet Nigeria in the app or on the website and open the betslip. If the slip already holds selections you want to keep, book or clear them first — the code box shows on an empty slip.",
      "Paste the code into the “Please insert booking code” field in the betslip. Paste rather than retype, so look-alike characters cannot creep in.",
      "Tap Load. The selections appear in your slip at SportyBet's current odds.",
      "Check every leg — teams, market, kick-off time and price — and remove anything you do not want.",
      "Log in, enter your own stake and place the bet only if the slip is right. Loading a code stakes nothing by itself.",
    ],
    loadNote:
      "A SportyBet code only loads on SportyBet Nigeria — a code booked on another bookmaker, or on SportyBet in another country, will not load here. The code carries the selections, not the prices: odds reload live when you load it and can be higher or lower than when the code was made.",
  },
  {
    slug: "bet9ja",
    id: "BET9JA",
    name: "Bet9ja",
    loadSteps: [
      "Open Bet9ja in the app or on the website and open the betslip (on mobile it sits in the bottom bar).",
      "Find “Load Booking Code” in the slip — on the classic site it is the “Insert Booking Number” box beside the betslip — and paste the code exactly as shown, with no spaces.",
      "Tap the load button beside the field (it can read “Book” on mobile). The selections fill your slip at Bet9ja's current odds.",
      "Check every leg — teams, market, kick-off time and price — and remove anything you do not want.",
      "Log in, enter your own stake and place the bet only if the slip is right. Loading a code stakes nothing by itself. You can also read the code to a cashier in a Bet9ja shop.",
    ],
    loadNote:
      "Bet9ja calls it a booking number, and a Bet9ja code only loads on Bet9ja. The code carries the selections, not the prices: odds reload live when you load it and can be higher or lower than when the code was made. Load it before the first match kicks off — started legs drop out of the slip.",
  },
  {
    slug: "betking",
    id: "BETKING",
    name: "BetKing",
    loadSteps: [
      "Open BetKing in the app or on the website. On mobile, tap Book A Bet in the bottom bar (or open the betslip); on desktop, find the betslip panel.",
      "Paste the code into the “Enter Booking Code” field. Paste rather than retype, so look-alike characters cannot creep in.",
      "Tap the arrow beside the field (Load on desktop). The selections appear in your slip at BetKing's current odds. If your slip already holds selections, BetKing asks whether to add to them or replace them.",
      "Check every leg — teams, market, kick-off time and price — and remove anything you do not want.",
      "Log in, enter your own stake and place the bet only if the slip is right. Loading a code stakes nothing by itself.",
    ],
    loadNote:
      "A BetKing code only loads on BetKing, even though BetKing and SportyBet codes look alike. The code carries the selections, not the prices: odds reload live when you load it and can be higher or lower than when the code was made. A match that has already started is left out when the code loads, so load it before the first kick-off.",
  },
  {
    slug: "1xbet",
    id: "1XBET",
    name: "1xBet",
    loadSteps: [
      "Open 1xBet Nigeria in the app or on the website and open the bet slip panel.",
      "Choose the option to load or enter a code in the slip — on the full website it sits under the bet slip as “Load bet slip”. This is the saved-slip code, not a promo code for bonuses.",
      "Paste the code exactly as shown, with no spaces, and confirm. The selections appear in your slip at 1xBet's current odds.",
      "Check every leg carefully — teams, the exact market name, kick-off time and price — because similar market labels sit side by side on 1xBet. Remove anything you do not want.",
      "Log in, enter your own stake and place the bet only if the slip is right. Loading a code stakes nothing by itself.",
    ],
    loadNote:
      "A 1xBet code only loads on 1xBet Nigeria — a code saved on another bookmaker, or on a 1xBet site for another country, may not load here. The code carries the selections, not the prices: odds reload live when you load it and can be higher or lower than when the code was made. A match that has already started drops out of the slip.",
  },
];

export const bookmakerPageBySlug = (slug: string): BookmakerPage | null =>
  BOOKMAKER_PAGES.find((b) => b.slug === slug) ?? null;

export const bookmakerPagePath = (slug: string) => `/booking-codes/${slug}`;

/** Where each public category's own tips live, for cross-links. */
export const BOOKING_CATEGORY_PATHS: Record<string, string> = {
  GENIUS: "/predictions/genius",
  GOALS: "/predictions/goals",
  BTTS: "/predictions/btts",
  DOUBLE_CHANCE: "/predictions/double-chance",
  STRAIGHT_WINS: "/predictions/straight-wins",
  OVER_2_5: "/predictions/over-2-5-goals",
  CORRECT_SCORE: "/predictions/correct-score",
  COMBO_BETS: "/predictions/combo-bets",
  BET_OF_THE_DAY: "/predictions/bet-of-the-day",
  WEEKEND: "/predictions/weekend",
  MIDWEEK: "/predictions/midweek",
  MULTI_BETS: "/multi-bets",
};

export const bookingCategoryPath = (category: string): string | null =>
  BOOKING_CATEGORY_PATHS[category] ?? null;

/** "29 Dec 2026" in Lagos time, for titles. */
export function lagosShortDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}`;
}

/** "1:05 pm WAT" in Lagos time, for the visible updated line. */
export function lagosTimeLabel(date: Date): string {
  const time = new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  return `${time} WAT`;
}

/** "29 Dec, 9:40 pm WAT" — a code's expiry, in Lagos time. */
export function lagosExpiryLabel(date: Date): string {
  return `${lagosShortDate(date).replace(/ \d{4}$/, "")}, ${lagosTimeLabel(date)}`;
}

export type BookingFaq = { question: string; answer: string };

/** Evergreen FAQ for a bookmaker page. Same questions on the hub, with the
 *  bookmaker name swapped for a general wording. */
export function bookingFaqs(bookmakerName: string | null): BookingFaq[] {
  const where = bookmakerName ?? "the bookmaker";
  const codeName = bookmakerName ? `${bookmakerName} booking code` : "booking code";
  return [
    {
      question: `What is a ${codeName}?`,
      answer: `A booking code is a short reference to a bet slip saved on ${where}. Entering it loads the same selections into your own slip, so you do not have to find each match and market yourself. It does not carry a stake, and loading it does not place a bet — you still check the slip, choose your own stake and confirm.`,
    },
    {
      question: "Why will a code not load?",
      answer: `The usual reasons: the code belongs to a different bookmaker (codes only load where they were booked), a character was mistyped, or a match on the slip has already kicked off or finished. Copy the code again from this page and paste it rather than retyping, and load it before the first kick-off. If it still refuses, the code has expired — use a current code from this page instead of an old one from a chat.`,
    },
    {
      question: "Why are the odds different from the odds shown here?",
      answer:
        "A code keeps the selections, not the prices. Odds reload live on the bookmaker when you load the code, so the total can be higher or lower than the figure shown when the code was published here. Always read the loaded slip's current odds before you stake, and remove any leg whose price no longer suits you.",
    },
    {
      question: "When do today's codes arrive, and when do they expire?",
      answer:
        "Fresh free codes are published here each morning, by 5am WAT, for the day's categories. Each code shows its expiry on this page, and expired codes are removed automatically — a code listed here is still live, and a code that has gone is not presented as today's.",
    },
    {
      question: "Does a booking code guarantee a win?",
      answer:
        "No. A booking code is only a way to load selections quickly; it changes nothing about the matches. Every selection can lose, longer slips lose more often, and no code is a sure thing. Stake only money you can afford to lose, and only if you are 18 or over.",
    },
  ];
}

/** schema.org FAQPage JSON-LD matching the visible FAQ exactly. */
export function faqJsonLd(faqs: BookingFaq[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
}

/** Category labels present in a set of codes, in display order. */
export function presentCategoryLabels(categories: readonly string[]): string[] {
  return PUBLIC_BOOKING_CATEGORIES.filter((c) => categories.includes(c)).map((c) =>
    bookingCategoryLabel(c),
  );
}
