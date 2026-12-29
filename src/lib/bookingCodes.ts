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
