/** Booking codes Phase 1 (Voclain, 29 Dec 2026): admin pastes codes built
 * by hand on SportyBet / Bet9ja / BetKing / 1xBet. No bookmaker API, no bookmaker
 * passwords ever held. Each bookmaker has its own code; odds reload live
 * on the bookmaker when the code is loaded, so shown odds are indicative. */
export const BOOKMAKERS = [
  { id: "SPORTYBET", name: "SportyBet" },
  { id: "BET9JA", name: "Bet9ja" },
  { id: "BETKING", name: "BetKing" },
  { id: "1XBET", name: "1xBet" },
] as const;
export type BookingBookmaker = (typeof BOOKMAKERS)[number]["id"];
export type BookingAudience = "FREE" | "VIP" | "PREMIUM";
/** Every category page carries its own codes except Today and Featured
 * (Voclain, 29 Dec 2026): too many games there for one slip. */
export const BOOKING_CATEGORIES = ["GENIUS","GOALS","BTTS","DOUBLE_CHANCE","STRAIGHT_WINS","OVER_2_5","CORRECT_SCORE","COMBO_BETS","BET_OF_THE_DAY","BANKER","WEEKEND","MIDWEEK","MULTI_BETS","VIP","PREMIUM"] as const;
export type BookingCategory = typeof BOOKING_CATEGORIES[number];
export const bookingCategoryLabel = (c:string)=>({GENIUS:"Genius",GOALS:"Goals",BTTS:"BTTS",DOUBLE_CHANCE:"Double Chance",STRAIGHT_WINS:"Straight Wins",OVER_2_5:"Over 2.5 Goals",CORRECT_SCORE:"Correct Score",COMBO_BETS:"Combo Bets",BET_OF_THE_DAY:"Bet of the Day",BANKER:"Banker",WEEKEND:"Weekend",MIDWEEK:"Midweek",MULTI_BETS:"Multi Bets",VIP:"VIP",PREMIUM:"Premium"} as Record<string,string>)[c]??c;
export const BOOKING_AUDIENCES: BookingAudience[] = ["FREE", "VIP", "PREMIUM"];

/** Audiences a viewer may see: Premium sees all, VIP never Premium codes. */
export function audiencesForTier(tier: string | null | undefined, isAdmin = false): BookingAudience[] {
  if (isAdmin || tier === "PREMIUM") return ["FREE", "VIP", "PREMIUM"];
  if (tier === "VIP") return ["FREE", "VIP"];
  return ["FREE"];
}
export function normalizeBookingCode(raw: string): string | null {
  const code = raw.trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z0-9][A-Z0-9-]{2,31}$/.test(code) ? code : null;
}
export function isBookingBookmaker(v: string): v is BookingBookmaker {
  return BOOKMAKERS.some((b) => b.id === v);
}
export const bookmakerName = (id: string) => BOOKMAKERS.find((b) => b.id === id)?.name ?? id;

/** Homepage (Voclain, 29 Dec 2026): Genius codes sit below the Genius
 * excerpt; two other categories' codes sit below the Featured excerpt,
 * rotating daily. Banker (free-account locked) and VIP/Premium (paid)
 * never appear on the public homepage. */
export const HOMEPAGE_CODE_POOL = ["GOALS","BTTS","DOUBLE_CHANCE","STRAIGHT_WINS","OVER_2_5","CORRECT_SCORE","COMBO_BETS","BET_OF_THE_DAY","WEEKEND","MIDWEEK","MULTI_BETS"] as const;

/** Two pool categories for the day, seeded by the Lagos date so every
 * visitor sees the same pair all day and it rotates tomorrow. Only
 * categories that actually have live codes are eligible. */
export function pickHomepageCodeCategories(dateKey: string, available: readonly string[]): string[] {
  const pool = HOMEPAGE_CODE_POOL.filter((c) => available.includes(c));
  let seed = 0;
  for (const ch of dateKey) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, 2);
}

/** One selection on a booked slip, stored in BookingCode.legsJson.
 * kickoffWAT is a Lagos wall-clock label ("31 Dec, 8:00 pm") as entered by
 * admin / the daily workflow — display only, never parsed for gating. */
export type BookingLeg = {
  fixture: string;
  market: string;
  selection: string;
  kickoffWAT: string;
  odds?: number;
};

const legText = (v: unknown, max: number) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

/** Sanitise legsJson from the database (or any untrusted JSON) into legs.
 * Malformed entries are dropped, never rendered raw. */
export function parseBookingLegs(raw: unknown): BookingLeg[] {
  if (!Array.isArray(raw)) return [];
  const legs: BookingLeg[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const fixture = legText(r.fixture, 120);
    const market = legText(r.market, 80);
    const selection = legText(r.selection, 80);
    const kickoffWAT = legText(r.kickoffWAT, 40);
    if (!fixture || !market || !selection || !kickoffWAT) continue;
    const odds =
      typeof r.odds === "number" && Number.isFinite(r.odds) && r.odds > 1 && r.odds <= 1000
        ? r.odds
        : undefined;
    legs.push({ fixture, market, selection, kickoffWAT, ...(odds ? { odds } : {}) });
  }
  return legs;
}

/** First kick-off label on the slip, in entered order (admin enters legs in
 * kick-off order; we do not guess-parse the label). */
export const firstKickoffLabel = (legs: readonly BookingLeg[]): string | null =>
  legs[0]?.kickoffWAT ?? null;

/** Product of leg odds, only when every leg carries odds — a partial product
 * would understate the slip, so it is never shown. */
export function legsTotalOdds(legs: readonly BookingLeg[]): number | null {
  if (!legs.length || legs.some((l) => !l.odds)) return null;
  return legs.reduce((acc, l) => acc * (l.odds as number), 1);
}

/** Shown total: the entered totalOdds wins; otherwise the full legs product. */
export const displayTotalOdds = (
  totalOdds: number | null | undefined,
  legs: readonly BookingLeg[],
): number | null => (totalOdds && totalOdds > 1 ? totalOdds : legsTotalOdds(legs));

/** Plain share text for WhatsApp / copy. No guaranteed-win wording, 18+. */
export function bookingShareText(input: {
  label: string;
  bookmaker: string;
  code: string;
  totalOdds?: number | null;
  legs?: readonly BookingLeg[];
  bookedLabel?: string | null;
}): string {
  const legs = input.legs ?? [];
  const lines = [
    `${input.label} booking code (${bookmakerName(input.bookmaker)}): ${input.code}`,
  ];
  if (legs.length) lines.push(`${legs.length} ${legs.length === 1 ? "leg" : "legs"}${firstKickoffLabel(legs) ? ` · first kick-off ${firstKickoffLabel(legs)} WAT` : ""}`);
  const total = displayTotalOdds(input.totalOdds, legs);
  if (total) lines.push(`Total odds ${total.toFixed(2)} when booked — odds can move when loaded.`);
  if (input.bookedLabel) lines.push(`Booked ${input.bookedLabel}.`);
  lines.push("Load it on the bookmaker, check every leg before staking. 18+ · betgenius.ng/booking-codes");
  return lines.join("\n");
}
