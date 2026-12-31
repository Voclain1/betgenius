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
const stripCopy = readFileSync("src/components/BookingStripCopy.tsx","utf8");
assert.ok(stripCopy.includes("CopyIcon") && !comp.includes(">Copy code<") && !stripCopy.includes(">Copy code<"), "code on button with copy icon, no copy words");
assert.ok(!comp.includes('"use client"') && stripCopy.includes('"use client"'), "strip is a server component; only copy/share buttons ship JS (perf budget)");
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

// Public booking-code pages, phase 1 (29 Dec 2026): hub + one page per
// bookmaker, FREE audience only, never Banker/VIP/Premium, server-side.
import {
  BOOKMAKER_PAGES,
  PUBLIC_BOOKING_CATEGORIES,
  PUBLIC_BOOKING_EXCLUDED_CATEGORIES,
  bookingCategoryPath,
  bookingFaqs,
  bookmakerPageBySlug,
  faqJsonLd,
} from "../src/lib/bookingCodePages";
assert.deepEqual(BOOKMAKER_PAGES.map((b) => b.slug), ["sportybet", "bet9ja", "betking", "1xbet"]);
assert.deepEqual(BOOKMAKER_PAGES.map((b) => b.id), ["SPORTYBET", "BET9JA", "BETKING", "1XBET"]);
assert.equal(bookmakerPageBySlug("sportybet")?.name, "SportyBet");
assert.equal(bookmakerPageBySlug("msport"), null, "unknown bookmaker slug 404s");
assert.deepEqual([...PUBLIC_BOOKING_EXCLUDED_CATEGORIES], ["BANKER", "VIP", "PREMIUM"]);
for (const locked of ["BANKER", "VIP", "PREMIUM"])
  assert.ok(!(PUBLIC_BOOKING_CATEGORIES as readonly string[]).includes(locked), `${locked} never on public booking pages`);
// Correct Score codes appear when entered (FREE, category CORRECT_SCORE).
assert.ok((PUBLIC_BOOKING_CATEGORIES as readonly string[]).includes("CORRECT_SCORE"), "Correct Score codes show on public pages");
assert.equal(bookingCategoryPath("CORRECT_SCORE"), "/predictions/correct-score");
for (const c of PUBLIC_BOOKING_CATEGORIES)
  assert.ok(bookingCategoryPath(c)?.startsWith("/"), `category cross-link for ${c}`);
for (const b of BOOKMAKER_PAGES) {
  assert.ok(b.loadSteps.length >= 4, `${b.name} how-to steps`);
  assert.ok(b.loadSteps.join(" ").includes(b.name), `${b.name} steps are bookmaker-specific`);
  assert.ok(b.loadNote.includes("18") || b.loadNote.length > 80, `${b.name} load note`);
}
const faqs = bookingFaqs("SportyBet");
assert.ok(faqs.length >= 4 && faqs.every((f) => f.question && f.answer.length > 40), "evergreen FAQ");
assert.ok(faqs.some((f) => /guarantee/i.test(f.question) && /^No\./.test(f.answer)), "no guaranteed-win claim");
const faqLd = faqJsonLd(faqs) as { "@type": string; mainEntity: unknown[] };
assert.equal(faqLd["@type"], "FAQPage");
assert.equal(faqLd.mainEntity.length, faqs.length, "FAQ schema matches visible FAQ");

const loader = readFileSync("src/lib/publicBookingCodes.ts", "utf8");
assert.ok(loader.includes('audience: "FREE"'), "public pages query FREE audience only, server-side");
assert.ok(loader.includes("PUBLIC_BOOKING_EXCLUDED_CATEGORIES"), "Banker/VIP/Premium categories excluded server-side");
assert.ok(loader.includes("active: true") && loader.includes("expiresAt: { gt: new Date() }"), "active unexpired only");
assert.ok(!loader.includes("audiencesForTier"), "public pages never widen by viewer tier");

const hub = readFileSync("src/app/(public)/booking-codes/page.tsx", "utf8");
const bookmakerPage = readFileSync("src/app/(public)/booking-codes/[bookmaker]/page.tsx", "utf8");
for (const [name, src] of [["hub", hub], ["bookmaker", bookmakerPage]] as const) {
  assert.ok(src.includes("getPublicBookingCodes"), `${name} reads through the gated loader`);
  assert.ok(src.includes("breadcrumbJsonLd") && src.includes("faqJsonLd"), `${name} Breadcrumb + FAQ schema`);
  assert.ok(src.includes("alternates: { canonical:"), `${name} canonical`);
  assert.ok(src.includes("force-dynamic"), `${name} server-rendered fresh, never stale`);
  assert.ok(!/\bAI\b|artificial intelligence/i.test(src), `${name} never mentions AI publicly`);
  assert.ok(!/guaranteed win|sure code|fixed match/i.test(src), `${name} no guaranteed claims`);
}
assert.ok(bookmakerPage.includes("notFound()"), "unknown bookmaker slug 404s");
assert.ok(hub.includes("BOOKMAKER_PAGES.map"), "hub links every bookmaker page");

const sections = readFileSync("src/components/BookingCodePageSections.tsx", "utf8");
assert.ok(sections.includes("BookingCodeCopyButton"), "tap-to-copy on code rows");
assert.ok(sections.includes("Expires") && sections.includes("totalOdds"), "category, odds and expiry shown");
assert.ok(sections.includes("Updated") && sections.includes("WAT"), "visible Updated WAT");
assert.ok(sections.includes("land by 5am WAT"), "no-code fallback, never stale");
assert.ok(sections.includes("/predictions/correct-score"), "cross-link to Correct Score page");
assert.ok(sections.includes("18+"), "18+ on public pages");
assert.ok(!/\bAI\b|artificial intelligence/i.test(sections), "sections never mention AI publicly");

const sitemap = readFileSync("src/lib/sitemapEntries.ts", "utf8");
assert.ok(sitemap.includes('absoluteUrl("/booking-codes")'), "hub in sitemap");
assert.ok(sitemap.includes("bookmakerPagePath(bookmaker.slug)"), "bookmaker pages in sitemap");
assert.ok(sitemap.includes('audience: "FREE"'), "sitemap lastModified from public codes only");

const footer = readFileSync("src/components/SiteFooter.tsx", "utf8");
assert.ok(footer.includes('["Booking codes", "/booking-codes"]'), "footer links the hub");
console.log("check-booking-codes public pages PASS");

// Booking hub legs (31 Dec 2026): legsJson + bookedAt + settled result,
// admin accepts legs, hub grid, gated existence, dated archive, share text.
import { parseBookingLegs, legsTotalOdds, displayTotalOdds, firstKickoffLabel, bookingShareText } from "../src/lib/bookingCodes";
const legs = parseBookingLegs([
  { fixture: "Arsenal vs Chelsea", market: "Over 2.5 Goals", selection: "Over 2.5", kickoffWAT: "31 Dec, 8:00 pm", odds: 1.85 },
  { fixture: "Real Madrid vs Sevilla", market: "Both Teams To Score", selection: "Yes", kickoffWAT: "31 Dec, 9:00 pm", odds: 1.7 },
  { fixture: "", market: "x", selection: "y", kickoffWAT: "z" },
  "junk",
]);
assert.equal(legs.length, 2, "malformed legs dropped");
assert.deepEqual(parseBookingLegs(null), []);
assert.deepEqual(parseBookingLegs({ legs: [] }), []);
assert.equal(firstKickoffLabel(legs), "31 Dec, 8:00 pm");
assert.ok(Math.abs((legsTotalOdds(legs) ?? 0) - 3.145) < 0.001, "legs product");
assert.equal(legsTotalOdds([{ ...legs[0], odds: undefined }]), null, "partial odds never shown as total");
assert.equal(displayTotalOdds(4.5, legs), 4.5, "entered total wins");
assert.equal(displayTotalOdds(null, legs), legsTotalOdds(legs));
const share = bookingShareText({ label: "Genius", bookmaker: "SPORTYBET", code: "AB12CD", legs, bookedLabel: "4:05 am WAT" });
assert.ok(share.includes("AB12CD") && share.includes("SportyBet") && share.includes("2 legs") && share.includes("18+"), "share text carries code, bookmaker, legs, 18+");
assert.ok(!/guaranteed|sure|fixed|\bAI\b/i.test(share), "share text: no guaranteed or AI wording");
assert.ok(schema.includes("legsJson") && schema.includes("Json?") && schema.includes("bookedAt") && schema.includes("settledResult"), "additive legs/booked/settled columns");
assert.ok(api.includes("legs: z.array(Leg)") && api.includes("settledResult: z.enum"), "admin API accepts legs + settled result");
assert.ok(admin.includes("one per line") && admin.includes("settle"), "admin form accepts legs, settle controls");
assert.ok(loader.includes("getGatedBookingCodes") && loader.includes("getPublicBookingArchive"), "gated summary + archive loaders");
assert.ok(loader.includes("code: open ? r.code : null") && loader.includes("legs: open ? legs : []"), "gated code/legs never leave server unentitled");
assert.ok(hub.includes("BookingHubGrid") && hub.includes("getViewerEntitlement"), "hub renders grid with viewer entitlement");
assert.ok(sections.includes("BookingHubGrid") && sections.includes("BOOKMAKERS.map") && sections.includes("No code today"), "category x bookmaker grid, all four bookmakers");
assert.ok(sections.includes("See") && sections.includes("selections") && sections.includes("Share on WhatsApp"), "expandable selections + share");
assert.ok(sections.includes("Free account unlocks") && sections.includes("members only"), "Banker free-gated, VIP/Premium gated on hub");
assert.ok(comp.includes("See selections") && comp.includes("bookingShareText") && comp.includes("firstKickoffLabel"), "category strips expand legs + share");
assert.ok(homeCodes.includes("legsJson") && strip.includes("legsJson"), "homepage + category strips read legs");
const archive = readFileSync("src/app/(public)/booking-codes/archive/page.tsx", "utf8");
assert.ok(archive.includes("index: false"), "dated archive noindex");
assert.ok(!sitemap.includes("/booking-codes/archive"), "archive not in sitemap");
assert.ok(!/\bAI\b|artificial intelligence/i.test(archive + sections + comp), "no AI wording on booking surfaces");
console.log("check-booking-codes hub legs PASS");
