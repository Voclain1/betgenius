/**
 * Detailed / Compact prediction feeds, and the homepage category buttons.
 *
 * Renders CategoryPredictionsList and PredictionViewSwitch to static markup —
 * no browser, database or running app — and asserts:
 *
 *   1. TODAY is table-only whatever view is asked for.
 *   2. Every other category renders Detailed as the PredictionCard grid and
 *      Compact as PredictionsTable, with the same rows in the same order.
 *   3. Compact carries no reasoning, and a locked row stays locked — pick,
 *      confidence AND the Over/Under line, which is derived from the pick.
 *   4. In-feed ads land at the same positions in both views, and a caller that
 *      does not opt in (the dashboard) gets none in either.
 *   5. The switch server-renders Compact with an accessible pressed state,
 *      and the stored preference reads, writes and fails safe to Compact.
 *   6. The homepage buttons say "Tips" and include Goals before Multi Bets.
 *
 * Run with the JSX override the automatic runtime needs:
 *   npx tsx --tsconfig scripts/tsconfig.render.json scripts/check-prediction-view.tsx
 */
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
// Must precede the component imports: PredictionCard reaches
// src/lib/categoryPredictions.ts, which calls React's server-only cache() at
// module load. Nothing here queries — the shim only lets the module load.
import "./lib/reactCacheShim";
import { CategoryPredictionsList } from "../src/components/CategoryPredictionsList";
import { FeedDayTabs } from "../src/components/FeedDayTabs";
import { FEED_DAYS, VISIBLE_FEED_DAYS, feedDayTabLabel, feedDayTile, parseFeedDay } from "../src/lib/feedDays";
import { PredictionViewSwitch } from "../src/components/PredictionViewSwitch";
import { BankerPredictionsEvidence } from "../src/components/BankerPredictionsGuide";
import {
  PREDICTION_VIEW_KEY,
  parsePredictionView,
  readPredictionView,
  writePredictionView,
} from "../src/lib/predictionView";
import { HOME_CATEGORY_LINKS, HOME_PERIOD_LINKS } from "../src/lib/homeCategoryLinks";
import { feedAdPositions } from "../src/lib/ads";

let passed = 0;
const failures: string[] = [];
const check = (l: string, c: boolean, got?: unknown) => {
  if (c) passed++;
  else failures.push(`${l}${got === undefined ? "" : `\n      got: ${JSON.stringify(String(got).slice(0, 300))}`}`);
};

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const count = (s: string, needle: string | RegExp) =>
  typeof needle === "string" ? s.split(needle).length - 1 : (s.match(needle) ?? []).length;

const REASONING = "Reasoning-sentinel-text";

function rows(n: number, over: Record<string, unknown> = {}) {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    category: "GENIUS",
    market: "Match Winner",
    pick: `Pick-${i}`,
    overUnder: `Over-${i}.5`,
    confidence: 70 + (i % 20),
    reasoning: `${REASONING} ${i}`,
    leagueName: "Premier League",
    leagueApiId: 39,
    homeTeam: `Home${i}Side`,
    awayTeam: `Away${i}Side`,
    // Relative to the clock: this row stands for "a tip not yet played". A fixed
    // date silently turned it into a past match once the calendar caught up.
    kickoff: new Date(Date.now() + 36 * 3_600_000).toISOString(),
    ...over,
  }));
}

/** Home team names in the order they appear in the markup. */
const order = (s: string) => [...s.matchAll(/Home(\d+)Side/g)].map((m) => Number(m[1])).filter((v, i, a) => a.indexOf(v) === i);
const ADS = 'aria-label="Advertisement"';
const CARD = /<article\b/g;
const TABLE = /<table\b/g;

// The compact date rail should scroll horizontally without widening the page.
{
  const output = html(<FeedDayTabs basePath="/predictions/genius" active="day-5" />);
  check("the public rail shows only days through +5", count(output, 'href="/predictions/genius') === VISIBLE_FEED_DAYS.length && VISIBLE_FEED_DAYS.length === 7);
  check("day 6–14 are not shown in the swipeable rail", !output.includes('href="/predictions/genius?date=day-6"') && !output.includes('href="/predictions/genius?date=day-14"'));
  check("future day active state", [...output.matchAll(/<a\b[^>]*>/g)].some(m =>
    m[0].includes('href="/predictions/genius?date=day-5"') && m[0].includes('aria-current="page"')));
  check("native horizontal swipe strip instead of a 3-column grid",
    output.includes('data-testid="feed-day-track"') && output.includes("overflow-x-auto")
    && output.includes("snap-x") && !output.includes("grid-cols-3"));
  check("each day has a two-line date tile",
    count(output, "tabular-nums") === VISIBLE_FEED_DAYS.length && output.includes("Swipe to browse dates"));
  check("selected date visible with an accessible name",
    output.includes("Predictions for") && output.includes("selected"));
  check("desktop has explicit scrolling controls",
    output.includes('aria-label="Scroll dates left"')
    && output.includes('aria-label="Scroll dates right"'));
  const anchor = new Date("2026-11-19T12:00:00Z");
  check("future tabs show weekday and date", FEED_DAYS.slice(3).every(day =>
    /^[A-Za-z]{3} \d{1,2} [A-Za-z]{3}$/.test(feedDayTabLabel(day, anchor))));
  check("date tile uses a consistent short date", feedDayTile("tomorrow", anchor).date === "20 Nov"
    && feedDayTile("day-2", anchor).date === "21 Nov");
  check("relative and absolute labels stay distinguishable",
    feedDayTile("today", anchor).eyebrow === "Today"
    && feedDayTile("day-2", anchor).eyebrow === "Sat");
  check("invalid date cannot expand scope", parseFeedDay("day-15") === "today");
  check("internal 14-day URLs remain valid", parseFeedDay("day-14") === "day-14");
}

// ===========================================================================
// 1. TODAY is table-only
// ===========================================================================
for (const view of ["detailed", "compact"] as const) {
  const out = html(<CategoryPredictionsList category="TODAY" rows={rows(4) as any} view={view} />);
  check(`TODAY (${view} requested) renders the table`, count(out, TABLE) === 1, out);
  check(`TODAY (${view} requested) renders no cards`, count(out, CARD) === 0);
}
{
  const out = html(<CategoryPredictionsList category="TODAY" rows={rows(4) as any} />);
  check("TODAY with no view is the table", count(out, TABLE) === 1 && count(out, CARD) === 0);
}

// ===========================================================================
// 2 & 3. Non-TODAY: Detailed = cards, Compact = table, same rows, no reasoning
// ===========================================================================
for (const category of ["GENIUS", "BANKER", "VIP", "GOALS", "PREMIUM"] as const) {
  const detailed = html(<CategoryPredictionsList category={category} rows={rows(5) as any} view="detailed" />);
  const compact = html(<CategoryPredictionsList category={category} rows={rows(5) as any} view="compact" />);
  const byDefault = html(<CategoryPredictionsList category={category} rows={rows(5) as any} />);

  check(`${category} detailed uses PredictionCard`, count(detailed, CARD) === 5 && count(detailed, TABLE) === 0, detailed);
  check(`${category} detailed keeps reasoning`, count(detailed, REASONING) === 5);
  check(`${category} with no view is detailed`, byDefault === detailed);
  check(`${category} compact uses PredictionsTable`, count(compact, TABLE) === 1 && count(compact, CARD) === 0, compact);
  check(`${category} compact has no reasoning`, !compact.includes(REASONING));
  check(`${category} compact has one body row per pick`, count(compact, "<tr") === 1 + 5);
  check(`${category} compact shows pick and Over/Under, never confidence`,
    compact.includes("Pick-3") && compact.includes("Over-3.5") && !compact.includes("73%"));
  check(`${category} same row order in both views`, JSON.stringify(order(detailed)) === JSON.stringify(order(compact)),
    `${order(detailed)} vs ${order(compact)}`);
}

// Weekend and midweek: compact only, and each row leads to the match's prediction page.
{
  const linked = html(<CategoryPredictionsList category="BANKER" rows={rows(3) as any} view="compact" linkRows />);
  const plain = html(<CategoryPredictionsList category="BANKER" rows={rows(3) as any} view="compact" />);
  check("linkRows: one arrow button per row to the match page", count(linked, /aria-label="Open the prediction for /g) === 3);
  check("linkRows: the pick links to the match page", /href="\/predictions\/match\/[^"]+"[^>]*>Pick-1<\/a>/.test(linked), linked.slice(linked.indexOf("Pick-1") - 200, linked.indexOf("Pick-1") + 20));
  check("linkRows is opt-in: the default compact table is unchanged", !plain.includes("Open the prediction for"));
  const period = readFileSync(join(__dirname, "..", "src", "components", "PeriodPredictionsPage.tsx"), "utf8");
  check("period pages render compact only, with linked rows",
    !period.includes('view="detailed"') && (period.match(/<CategoryPredictionsList\b[^>]*\blinkRows\b/g) ?? []).length === 2);
}

// VIP and PREMIUM for a reader without access: a subscribe cover, no data.
{
  const { PaidFeedCover } = require("../src/components/PaidFeedCover");
  const out = html(<PaidFeedCover tier="VIP" floor={75} signedIn={false} path="/predictions/vip" />);
  const member = html(<PaidFeedCover tier="Premium" floor={80} signedIn path="/predictions/premium" />);
  check("paid cover: states the bar and no count", out.includes("VIP picks are for VIP members") && out.includes("clears our VIP confidence bar") && out.includes("confirmed by the market") && !/\d+% confidence/.test(out) && !/\d+ VIP picks?\b/.test(out));
  check("paid cover: signed out sees Subscribe and a log-in link back to the feed", out.includes("Subscribe to VIP") && out.includes("/login?callbackUrl=%2Fpredictions%2Fvip"));
  check("paid cover: a free member sees Upgrade and no log-in link", member.includes("Upgrade to Premium") && !member.includes("Log in"));
  const page = readFileSync(join(__dirname, "..", "src", "app", "(public)", "predictions", "[category]", "page.tsx"), "utf8");
  check("paid feed page: covered days render PaidFeedCover instead of the list", /paidCovered \? \([\s\S]*?<PaidFeedCover[\s\S]*?\) : \(\s*<PredictionViewSwitch/.test(page));
  check("paid feed page: no structured data names a paid feed's matches", page.includes("(paidFeed ? [] : rows)"));
  check("paid feed page: every day is covered, a day with no picks included", page.includes("const paidCovered = paidFeed && !canView;"));
  // No hero stat boxes since 29 Dec 2026: count and win rate live in the
  // hero description, and a covered feed's description is the bare blurb.
  check("paid feed page: a covered feed shows no win rate", page.includes("!paidCovered && record?.rate != null"));
  check("paid feed page: a covered feed's summary sentence (with its count) is left out", /const heroBlurb = paidCovered\s*\? blurb\s*:/.test(page));
  check("paid feed page: the description carries no count and is the same on an empty day", /if \(cat === "VIP" \|\| cat === "PREMIUM"\) \{\s*return \{[\s\S]*?\};\s*\}\s*const rows = await getCategoryPredictions/.test(page));
  check("paid feed page: past results are members-only", /paidFeed && !canView \? \(\s*<PaidResultsCover/.test(page));
  const { PaidResultsCover } = require("../src/components/PaidFeedCover");
  const resultsCover = html(<PaidResultsCover tier="VIP" signedIn={false} />);
  check("paid results cover: an invitation, no days", resultsCover.includes("Past VIP results") && resultsCover.includes("Subscribe to VIP") && !resultsCover.includes("<button"));
  const route = readFileSync(join(__dirname, "..", "src", "app", "api", "predictions", "results", "route.ts"), "utf8");
  check("results API: refuses VIP/Premium days to non-members before reading any rows",
    route.indexOf("MEMBERS_ONLY_RESULTS.includes(category)") > 0 && route.indexOf("MEMBERS_ONLY_RESULTS.includes(category)") < route.indexOf("getFeedDayResults(category"));
}

// The Score column: its own column after Pick, never folded into the match name.
{
  const settled = html(<CategoryPredictionsList category="TODAY" rows={rows(1, { finalHomeScore: 2, finalAwayScore: 1 }) as any} />);
  const upcoming = html(<CategoryPredictionsList category="TODAY" rows={rows(1) as any} />);
  check("score column: header sits right after Pick", /Pick<\/th><th[^>]*>Score<\/th>/.test(settled), settled.slice(0, 600));
  check("score column: a settled tip shows FT and its result", settled.includes(">FT<") && /2<span[^>]*>-<\/span>1/.test(settled));
  // The dash shows from sm up; on phones the row reflows and an empty score takes no space.
  check("score column: a tip not yet played shows a dash", /Score<\/th>[\s\S]*<td class="[^"]*whitespace-nowrap[^"]*"><span class="text-xs text-gray-500 hidden sm:inline">—<\/span>/.test(upcoming));
  // Phones: one table reflowed into stacked rows, not a second copy of the list.
  check("phone layout: rows reflow into a grid on small screens", /<tr class="[^"]*\bgrid [^"]*sm:table-row/.test(upcoming));
  // Every tip opens its prediction, on every page, with or without linkRows:
  // on phones the teams are a link stretched over the whole row.
  check("links: a phone row without linkRows still links to its match page", /<a class="block[^"]*after:absolute after:inset-0[^"]*" href="\/predictions\/match\/home0side-vs-away0side-/.test(upcoming), upcoming.slice(0, 600));
  check("links: the pick links to the match page too", /<a [^>]*href="\/predictions\/match\/[^"]*"[^>]*>[^<]*<\/a><\/td>/.test(upcoming));
  const card = html(<CategoryPredictionsList category="FEATURED" rows={rows(1) as any} view="detailed" />);
  check("links: a detailed card has a Full prediction link", /href="\/predictions\/match\/[^"]*"[^>]*>Full prediction/.test(card));
  check("phone layout: the column headers hide on small screens", /<thead class="hidden [^"]*sm:table-header-group/.test(upcoming));
  // Every team shows a crest: the CDN image by id, or an initials badge without one.
  const noIds = html(<CategoryPredictionsList category="TODAY" rows={rows(1, { homeTeamApiId: null, awayTeamApiId: null }) as any} />);
  check("crest: a team without an id still shows an initials badge", /ring-brand-border[^"]*"[^>]*>HO<\/span>/.test(noIds) || noIds.includes(">HO</span>"), noIds.slice(0, 400));
  check("phone layout: home and away each get their own line", (upcoming.match(/truncate text-sm font-bold/g) ?? []).length === 2);
  check("score column: the match name keeps its vs", upcoming.includes('<span class="text-gray-500">vs</span>'));
}

// Detailed cards: the score opposite the team names once there is one, nothing before.
{
  const settled = html(<CategoryPredictionsList category="BANKER" rows={rows(1, { finalHomeScore: 3, finalAwayScore: 0 }) as any} view="detailed" />);
  const upcoming = html(<CategoryPredictionsList category="BANKER" rows={rows(1) as any} view="detailed" />);
  check("card: a settled tip shows FT and its result beside the teams", settled.includes(">FT<") && /3<span[^>]*>-<\/span>0/.test(settled));
  check("card: before kickoff the score adds nothing (no dash, no FT)", !upcoming.includes(">FT<") && !upcoming.includes('<span class="text-xs text-gray-500">—</span>'));
  const home = readFileSync(join(__dirname, "..", "src", "app", "(public)", "page.tsx"), "utf8");
  check("homepage Genius uses the shared tip table (crests, Score column, linked rows)", home.includes("<PredictionsTable rows={genius as any} linkRows />") && !home.includes("Market / Pick"));
  const css = readFileSync(join(__dirname, "..", "src", "app", "globals.css"), "utf8");
  const masthead = readFileSync(join(__dirname, "..", "src", "components", "CategoryMasthead.tsx"), "utf8");
  const footer = readFileSync(join(__dirname, "..", "src", "components", "SiteFooter.tsx"), "utf8");
  check("light theme: hero, mastheads and footer carry the brand surface",
    home.includes('className="brand-surface relative') && masthead.includes('className="brand-surface relative') && footer.includes('className="brand-surface '));
  check("light theme: the brand surface is defined for both light selectors and never for dark",
    css.includes(':root:not([data-theme]) .brand-surface') && css.includes(':root[data-theme="light"] .brand-surface') && !css.includes('[data-theme="dark"] .brand-surface'));
}

// Yesterday's result chips survive into Compact (PredictionsTable's Result column).
{
  const settled = rows(3).map((r, i) => ({ ...r, outcome: i === 0 ? "WON" : "LOST" }));
  const compact = html(<CategoryPredictionsList category="GENIUS" rows={settled as any} view="compact" />);
  check("compact shows the Result column on a settled day", compact.includes(">Result<") && compact.includes(">WON<"));
}

// Locked rows, shaped exactly as /predictions/[category] shapes them.
{
  const locked = rows(3).map((r) => ({
    ...r,
    pick: "LOCKED",
    reasoning: "Subscribe to VIP or Premium to unlock this tip and full reasoning.",
    confidence: null,
    odds: null,
    overUnder: null,
    locked: true,
  }));
  const compact = html(<CategoryPredictionsList category="VIP" rows={locked as any} view="compact" />);
  check("locked compact rows say LOCKED", count(compact, ">LOCKED<") === 3, compact);
  check("locked compact rows show no confidence", !/\d+%/.test(compact));
  check("locked compact rows carry no lock-reason prose", !compact.includes("Subscribe to VIP"));

  // Defence in depth: even if a caller forgets to null the line, the table masks it.
  const leaky = locked.map((r, i) => ({ ...r, overUnder: `Over-${i}.5` }));
  const masked = html(<CategoryPredictionsList category="GOALS" rows={leaky as any} view="compact" />);
  check("the table masks Over/Under on a locked row", !masked.includes("Over-0.5") && !masked.includes("Over-2.5"), masked);

  const detailed = html(<CategoryPredictionsList category="VIP" rows={locked as any} view="detailed" />);
  check("locked detailed rows are still locked cards", count(detailed, "Upgrade to unlock") === 3);
}

// ===========================================================================
// 4. Ads: same positions in both views; none without the opt-in
// ===========================================================================
{
  const n = 20;
  const expected = feedAdPositions(n);
  check("fixture is long enough to carry ads", expected.length === 2, expected);
  const segments = (s: string) => s.split(ADS).map((part) => order(part).length);

  for (const view of ["detailed", "compact"] as const) {
    const withAds = html(<CategoryPredictionsList category="GENIUS" rows={rows(n) as any} withAds view={view} />);
    check(`${view}: ${expected.length} in-feed ads`, count(withAds, ADS) === expected.length, count(withAds, ADS));
    // Picks between consecutive ads: an ad after rows 6 and 12 of 20 gives 6, 6, 8
    // (each ad's own markup contains no team names, so the split is clean).
    const sizes = segments(withAds);
    const want = [...expected, n].map((p, i, a) => p - (i === 0 ? 0 : a[i - 1]));
    check(`${view}: ads sit after rows ${expected.join(", ")}`, JSON.stringify(sizes) === JSON.stringify(want), `${sizes} want ${want}`);

    // The dashboard's call: no withAds.
    const dash = html(<CategoryPredictionsList category="GENIUS" rows={rows(n) as any} view={view} />);
    check(`${view}: no ads without the opt-in (dashboard)`, count(dash, ADS) === 0);
  }
  const today = html(<CategoryPredictionsList category="TODAY" rows={rows(n) as any} withAds />);
  check("TODAY keeps its in-feed ads", count(today, ADS) === expected.length);
}

// Source-level guards the render cannot see.
{
  const root = join(__dirname, "..");
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  const dashboard = read("src/app/dashboard/page.tsx");
  check("dashboard does not pass withAds", !/\bwithAds\b/.test(dashboard));
  check("dashboard does not render the view switch", !dashboard.includes("PredictionViewSwitch"));

  const page = read("src/app/(public)/predictions/[category]/page.tsx");
  check("category page gives TODAY its own branch, without the switch",
    /cat === "TODAY" \? \(\s*<>[\s\S]*?<CategoryPredictionsList category=\{cat\} rows=\{shaped as any\} withAds showCorrectScore midFeedPromo=\{midFeedPromo\} \/>\s*<\/>\s*\) : \(\s*[\s\S]*?<PredictionViewSwitch/.test(page));
  check("category page renders both views with ads", count(page, 'withAds view="detailed"') === 1 && count(page, 'withAds view="compact"') === 1);
  check("category page nulls Over/Under on locked rows", /overUnder: null,\s*locked: true/.test(page));

  for (const f of [
    "src/app/(public)/predictions/team/[slug]/page.tsx",
    "src/app/(public)/predictions/league/[slug]/page.tsx",
    "src/app/(public)/predictions/cup/[slug]/page.tsx",
    "src/app/(public)/predictions/btts/page.tsx",
    "src/app/(public)/predictions/over-2-5-goals/page.tsx",
    "src/app/(public)/predictions/double-chance/page.tsx",
  ]) {
    const src = read(f);
    check(`${f.split("/").slice(-3, -1).join("/")} offers the view switch`, src.includes("<PredictionViewSwitch") && src.includes('view="compact"') && src.includes('view="detailed"'));
  }

  const sw = read("src/components/PredictionViewSwitch.tsx");
  check("the switch is a client component", sw.startsWith('"use client"'));
  check("the switch fetches nothing", !/\bfetch\(|prisma|@\/lib\/categoryPredictions/.test(sw));
  check("the switch imports no ads", !sw.includes("components/ads"));
}

// ===========================================================================
// 5. The switch and the stored preference
// ===========================================================================
{
  const out = html(
    <PredictionViewSwitch
      tabs={<nav>TABS</nav>}
      intro={<p>INTRO</p>}
      detailed={<div>DETAILED-VIEW</div>}
      compact={<div>COMPACT-VIEW</div>}
    />,
  );
  check("server render shows Compact", out.includes("COMPACT-VIEW") && !out.includes("DETAILED-VIEW"), out);
  check("controls are a labelled group", out.includes('role="group"') && out.includes('aria-label="Prediction view"'));
  check("Compact is pressed, Detailed is not",
    /aria-pressed="true"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Compact</.test(out) && /aria-pressed="false"[^>]*>(?:<svg[\s\S]*?<\/svg>)?Detailed</.test(out), out);
  check("buttons are type=button", count(out, 'type="button"') === 2);
  check("tabs, then intro, then the list",
    out.indexOf("TABS") < out.indexOf("Prediction view") && out.indexOf("Prediction view") < out.indexOf("INTRO") &&
      out.indexOf("INTRO") < out.indexOf("COMPACT-VIEW"));
}
{
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  const throwing = {
    getItem: () => { throw new Error("SecurityError"); },
    setItem: () => { throw new Error("QuotaExceededError"); },
  };

  check("the key is the shared one", PREDICTION_VIEW_KEY === "betgenius-prediction-view");
  check("missing value falls back to compact", readPredictionView(memory()) === "compact");
  check("no storage falls back to compact", readPredictionView(null) === "compact" && readPredictionView(undefined) === "compact");
  check("throwing storage falls back to compact", readPredictionView(throwing) === "compact");
  for (const bad of ["Compact", "table", "", "null", "1", " compact"]) {
    const s = memory();
    s.setItem(PREDICTION_VIEW_KEY, bad);
    check(`invalid value ${JSON.stringify(bad)} falls back to compact`, readPredictionView(s) === "compact");
  }
  check("parse rejects non-strings", parsePredictionView(1) === "compact" && parsePredictionView({}) === "compact");

  // One key for every feed: a choice made on Genius is what Banker/VIP/Goals read.
  const s = memory();
  writePredictionView(s, "compact");
  check("compact is stored under the shared key", s.m.get(PREDICTION_VIEW_KEY) === "compact");
  check("compact persists for the next feed", readPredictionView(s) === "compact");
  writePredictionView(s, "detailed");
  check("switching back persists detailed", readPredictionView(s) === "detailed");
  let threw = false;
  try { writePredictionView(throwing, "compact"); } catch { threw = true; }
  check("a failing write does not throw", !threw);
}

// ===========================================================================
// 6. Homepage category buttons
// ===========================================================================
{
  const want = [
    ["Banker Tips", "/predictions/banker"],
    ["Today's Tips", "/predictions/today"],
    ["Genius Tips", "/predictions/genius"],
    ["Featured Tips", "/predictions/featured"],
    ["Premium Tips", "/predictions/premium"],
    ["VIP Tips", "/predictions/vip"],
    ["Goals Tips", "/predictions/goals"],
    ["Multi Bet Tips", "/multi-bets"],
  ];
  const got = HOME_CATEGORY_LINKS.map((l) => [l.label, l.href]);
  check("homepage buttons are the explicit Tips labels, in order", JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
  check("homepage includes Goals Tips", HOME_CATEGORY_LINKS.some((l) => l.label === "Goals Tips" && l.href === "/predictions/goals"));
  check("every homepage label says Tips", HOME_CATEGORY_LINKS.every((l) => /Tips$/.test(l.label)));

  const home = readFileSync(join(__dirname, "..", "src", "app", "(public)", "page.tsx"), "utf8");
  check("homepage renders top 6 HOME_CATEGORY_LINKS + More", home.includes("HOME_CATEGORY_LINKS.slice(0, 6).map(") && home.includes("HOME_CATEGORY_LINKS.slice(6).map(") && home.includes("More tips"));
  check("homepage renders the weekend and midweek links as their own group", home.includes("HOME_PERIOD_LINKS.map(") &&
    JSON.stringify(HOME_PERIOD_LINKS.map((l) => l.href)) === JSON.stringify(["/predictions/weekend", "/predictions/midweek"]));
  check("See all Genius Tips still links to the Genius feed (full width on phones)",
    home.includes('<Link href="/predictions/genius" className="btn btn-primary w-full justify-center sm:w-auto">See all Genius Tips</Link>'));
  {
    const { standalonePickText } = require("../src/lib/markets");
    check("a bare BTTS pick reads \"BTTS No\" in the tip table", standalonePickText("No", "BTTS") === "BTTS No" && standalonePickText("Yes", null, "Both Teams to Score") === "BTTS Yes");
    check("other picks pass through", standalonePickText("Over 1.5 Goals", "OVER_UNDER") === "Over 1.5 Goals" && standalonePickText("No", "OTHER") === "No");
    check("the tip table uses it", readFileSync(join(__dirname, "../src/components/PredictionsTable.tsx"), "utf8").includes("standalonePickText(p.pick, p.marketType, p.market)"));
  }
}

{
  const registration = html(<CategoryPredictionsList category="BANKER" rows={rows(1, { locked: true, pick: "LOCKED", reasoning: "Sign up free", confidence: null, unlockHref: "/register" }) as any} />);
  check("registration-locked Banker card links to free signup", registration.includes('href="/register"') && registration.includes("Sign up free to unlock"));
  check("registration-locked Banker card does not offer a paid upgrade", !registration.includes("Upgrade to unlock"));
  const paid = html(<CategoryPredictionsList category="VIP" rows={rows(1, { locked: true, pick: "LOCKED", reasoning: "Subscribe", confidence: null }) as any} />);
  check("paid locked card preserves pricing destination", paid.includes('href="/pricing"') && paid.includes("Upgrade to unlock"));
}

{
  const evidence = html(<BankerPredictionsEvidence record={{ won: 15, lost: 5, void: 2, total: 22, decided: 20, rate: 0.75 }} />);
  check("Banker evidence gives the actual all-time rate and denominator", evidence.includes("75%") && evidence.includes("20 decided picks"));
  check("Banker evidence distinguishes all-time and calendar-month records", evidence.includes("all published Banker results") && evidence.includes("current calendar month"));
  const thin = html(<BankerPredictionsEvidence record={{ won: 1, lost: 0, void: 20, total: 21, decided: 1, rate: 1 }} />);
  check("void-heavy samples do not publish a misleading Banker percentage", !thin.includes("100%") && thin.includes("at least 20"));
  check("Banker evidence explains profit and accumulator limitations", evidence.includes("does not measure profit") && evidence.includes("not an instruction to combine every selection"));
}

console.log(`\n${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAIL  ${f}`);
process.exit(failures.length ? 1 : 0);
