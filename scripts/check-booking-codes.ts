import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { audiencesForTier, normalizeBookingCode, BOOKMAKERS, BOOKING_CATEGORIES, bookingCategoryLabel } from "../src/lib/bookingCodes";
assert.deepEqual(BOOKMAKERS.map(b=>b.name), ["SportyBet","Bet9ja","BetKing","1xBet"]);
assert.deepEqual(audiencesForTier(null), ["FREE"]);
assert.deepEqual(audiencesForTier("VIP"), ["FREE","VIP"], "VIP never Premium codes");
assert.deepEqual(audiencesForTier("PREMIUM"), ["FREE","VIP","PREMIUM"]);
assert.equal(normalizeBookingCode(" ab12 cd "), "AB12CD");
assert.equal(normalizeBookingCode("x"), null);
assert.equal(normalizeBookingCode("bad_code!"), null);
const api = readFileSync("src/app/api/admin/booking-codes/route.ts","utf8");
assert.ok(api.includes("isAdmin"), "admin only");
assert.ok(!/password/i.test(api), "no bookmaker passwords");
const page = readFileSync("src/app/(public)/multi-bets/page.tsx","utf8");
assert.ok(page.includes("BookingCodesStrip"), "multi-bets shows strip before first combo");
const strip = readFileSync("src/components/BookingCodesStrip.tsx","utf8");
assert.ok(strip.includes('viewer.status==="ACTIVE"'), "expired paid gets free codes only");
const comp = readFileSync("src/components/BookingCodes.tsx","utf8");
assert.ok(comp.includes("CopyIcon") && !comp.includes(">Copy code<"), "code on button with copy icon, no copy words");
const cat = readFileSync("src/app/(public)/predictions/[category]/page.tsx","utf8");
assert.ok(cat.indexOf("<BookingCodesStrip") < cat.indexOf("<CategoryPredictionsList"), "strip before first tip");
const schema = readFileSync("prisma/schema.prisma","utf8");
assert.ok(schema.includes("model BookingCode") && schema.includes("@@unique([bookmaker, audience, category, validFor])"));

assert.ok(strip.includes('category==="VIP"') && strip.includes("Sign up free"),"VIP only + Banker locked");
assert.ok(!cat.includes('cat === "FEATURED" && <BookingCodesStrip') && !cat.includes('cat === "TODAY" && <BookingCodesStrip'));

// All categories except Today/Featured carry own codes (Voclain, 29 Dec 2026).
assert.deepEqual([...BOOKING_CATEGORIES], ["GENIUS","GOALS","BTTS","DOUBLE_CHANCE","STRAIGHT_WINS","OVER_2_5","CORRECT_SCORE","COMBO_BETS","BET_OF_THE_DAY","BANKER","WEEKEND","MIDWEEK","MULTI_BETS","VIP","PREMIUM"]);
assert.ok(!(BOOKING_CATEGORIES as readonly string[]).includes("TODAY") && !(BOOKING_CATEGORIES as readonly string[]).includes("FEATURED"));
for (const c of BOOKING_CATEGORIES) assert.ok(bookingCategoryLabel(c).length > 0 && !bookingCategoryLabel(c).includes("_"), `label for ${c}`);
assert.ok(api.includes("z.enum(BOOKING_CATEGORIES)"), "admin API accepts every booking category");
const admin = readFileSync("src/app/admin/booking-codes/page.tsx","utf8");
assert.ok(admin.includes("BOOKING_CATEGORIES.map"), "admin dropdown lists every booking category");
assert.ok(cat.includes('cat === "TODAY" || cat === "FEATURED" ? null') && cat.includes('"COMBO_BETS"'), "dynamic feeds: own codes, Today/Featured none, combo mapped");
const pageHas = (path: string, category: string) =>
  assert.ok(readFileSync(path,"utf8").includes(`<BookingCodesStrip category="${category}" />`), `${path} shows ${category} codes`);
pageHas("src/app/(public)/predictions/btts/page.tsx","BTTS");
pageHas("src/app/(public)/predictions/double-chance/page.tsx","DOUBLE_CHANCE");
pageHas("src/app/(public)/predictions/straight-wins/page.tsx","STRAIGHT_WINS");
pageHas("src/app/(public)/predictions/over-2-5-goals/page.tsx","OVER_2_5");
pageHas("src/app/(public)/predictions/correct-score/page.tsx","CORRECT_SCORE");
pageHas("src/app/(public)/predictions/bet-of-the-day/page.tsx","BET_OF_THE_DAY");
pageHas("src/app/(public)/multi-bets/page.tsx","MULTI_BETS");
const period = readFileSync("src/components/PeriodPredictionsPage.tsx","utf8");
assert.ok(period.includes('"WEEKEND" : "MIDWEEK"'), "weekend/midweek pages show own codes");
assert.ok(!readFileSync("src/app/(public)/multi-bets/page.tsx","utf8").includes('category="BANKER"'), "multi-bets no longer shows Banker codes");

console.log("check-booking-codes PASS");
const banner = readFileSync("src/components/BankerFreeUnlockBanner.tsx","utf8");
assert.ok(cat.includes("{needsRegistration && <BankerFreeUnlockBanner />}"), "banner only when logged-out Banker gate applies");
assert.ok(banner.includes("Free account unlocks Banker"), "banner says unlocking is free, not paid");
assert.ok(banner.includes("/register?callbackUrl=/predictions/banker") && banner.includes("/login?callbackUrl=/predictions/banker"), "banner returns visitor to Banker after auth");
assert.ok(strip.includes("/register?callbackUrl=/predictions/banker"), "locked codes strip returns visitor to Banker after signup");

// Homepage codes (Voclain, 29 Dec 2026): Genius below its excerpt, two
// rotating categories below Featured, compact, free only.
import { HOMEPAGE_CODE_POOL, pickHomepageCodeCategories } from "../src/lib/bookingCodes";
assert.ok(!(HOMEPAGE_CODE_POOL as readonly string[]).includes("GENIUS"), "Genius shown separately, not in rotation");
for (const locked of ["BANKER", "VIP", "PREMIUM", "TODAY", "FEATURED"])
  assert.ok(!(HOMEPAGE_CODE_POOL as readonly string[]).includes(locked), `${locked} never on homepage rotation`);
const avail = [...HOMEPAGE_CODE_POOL];
const pair = pickHomepageCodeCategories("2026-12-29", avail);
assert.equal(pair.length, 2);
assert.deepEqual(pair, pickHomepageCodeCategories("2026-12-29", avail), "same pair all day");
assert.notDeepEqual(pair, pickHomepageCodeCategories("2026-12-30", avail), "rotates tomorrow");
assert.deepEqual(pickHomepageCodeCategories("2026-12-29", ["GOALS"]), ["GOALS"], "only categories with live codes");
assert.deepEqual(pickHomepageCodeCategories("2026-12-29", []), []);
const home = readFileSync("src/app/(public)/page.tsx", "utf8");
assert.ok(home.indexOf("<HomepageGeniusCodes />") > home.indexOf("rows={genius"), "Genius codes below Genius excerpt");
assert.ok(home.indexOf("<HomepageFeaturedCodes />") > home.indexOf("rows={featuredRows}"), "rotating codes below Featured excerpt");
assert.ok(home.includes('day === "today" && <HomepageGeniusCodes />') && home.includes('day === "today" && <HomepageFeaturedCodes />'), "homepage codes today only");
const homeCodes = readFileSync("src/components/HomepageBookingCodes.tsx", "utf8");
assert.ok(homeCodes.includes('audience: "FREE"') && homeCodes.includes("compact"), "homepage codes free + compact");
assert.ok(comp.includes("compact"), "compact strip variant exists");
console.log("check-booking-codes homepage PASS");

// Half-size strips + hero cleanup (Voclain, 29 Dec 2026): no stat boxes on
// category pages, description merged into hero, win rate phrased in copy,
// small scroll-to-tips button.
assert.ok(comp.includes('"p-2"') && comp.includes('"p-2.5"') && !comp.includes("sm:p-5"), "booking strips half size");
const masthead = readFileSync("src/components/CategoryMasthead.tsx", "utf8");
assert.ok(masthead.includes("tipsHref") && masthead.includes("See tips"), "small scroll-to-tips button");
for (const path of [
  "src/app/(public)/predictions/[category]/page.tsx",
  "src/app/(public)/predictions/btts/page.tsx",
  "src/app/(public)/predictions/correct-score/page.tsx",
  "src/app/(public)/predictions/double-chance/page.tsx",
  "src/app/(public)/predictions/over-2-5-goals/page.tsx",
  "src/app/(public)/predictions/straight-wins/page.tsx",
  "src/app/(public)/predictions/bet-of-the-day/page.tsx",
  "src/app/(public)/multi-bets/page.tsx",
  "src/components/PeriodPredictionsPage.tsx",
]) {
  const src = readFileSync(path, "utf8");
  assert.ok(!src.includes("stats={"), `${path}: no hero stat boxes`);
  assert.ok(src.includes('tipsHref="#tips"') && src.includes('id="tips"'), `${path}: scroll-to-tips wired`);
}
assert.ok(!cat.includes("<AnswerSummary"), "below-hero description merged into hero");
assert.ok(cat.includes("categorySummary({") && cat.includes("win rate for this feed is"), "count + win rate phrased in hero description");
assert.ok(period.includes("short list, not the whole card") && period.indexOf("short list") < period.indexOf("tipsHref"), "period description merged into hero");
console.log("check-booking-codes hero PASS");
