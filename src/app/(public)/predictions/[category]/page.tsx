import { PredictionDiscovery } from "@/components/PredictionDiscovery";
import { PromoBanner, TelegramBanner } from "@/components/PromoBanners";
import { hasDiscoveryFilters, type DiscoveryParams } from "@/lib/predictionDiscovery";
import { notFound } from "next/navigation";
import Link from "next/link";
import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { canViewCategory } from "@/lib/access";
import { getViewerEntitlement } from "@/lib/viewerEntitlement";
import { isPaidTier } from "@/lib/entitlement";
import { CategoryPredictionsList } from "@/components/CategoryPredictionsList";
import { PredictionViewSwitch } from "@/components/PredictionViewSwitch";
import {
  CATEGORY_SLUGS as SLUGS,
  CATEGORY_NAMES as NAMES,
  CATEGORY_BLURBS as BLURBS,
  CATEGORY_CHIP_LABELS,
  getCategoryPredictions,
  parseFeedDay,
  dayShowsOutcomes,
  feedDayHref,
} from "@/lib/categoryPredictions";
import { FeedDayTabs } from "@/components/FeedDayTabs";
import { CategoryMasthead } from "@/components/CategoryMasthead";
import { getCategoryTrackRecord, MIN_SETTLED_SAMPLE_SIZE } from "@/lib/trackRecord";
import { AnswerSummary } from "@/components/AnswerSummary";
import { categorySummary } from "@/lib/answerSummary";
import { JsonLd, breadcrumbJsonLd, sportsEventsForFixtures, fixtureSample, SITE_NAME } from "@/lib/seo";
import { getFixtureEventContext } from "@/lib/predictionScope";
import { FollowButton } from "@/components/FollowButton";
import { TodayPredictionsEvidence, TodayPredictionsGuide } from "@/components/TodayPredictionsGuide";
import { BankerPredictionsEvidence, BankerPredictionsIntro } from "@/components/BankerPredictionsGuide";
import { matchKey } from "@/lib/slug";
import { lagosDayLabel } from "@/lib/lagosDate";
import { feedDayOffset, feedDayText, feedDayTitle } from "@/lib/feedDays";
import { FeedResults } from "@/components/FeedResults";
import { PaidFeedCover, PaidResultsCover } from "@/components/PaidFeedCover";
import { PREMIUM_CONFIDENCE_FLOOR, VIP_CONFIDENCE_FLOOR } from "@/lib/geniusCuration";
import { firstResultsDay } from "@/lib/feedResults";
import { MarketChips } from "@/components/MarketChips";
import { BookingCodesStrip } from "@/components/BookingCodesStrip";
import type { BookingCategory } from "@/lib/bookingCodes";
import { BankerFreeUnlockBanner } from "@/components/BankerFreeUnlockBanner";
import { loadPaidCardDetails, getPaidPerformance } from "@/lib/paidFeedData";
import { PaidFeedIntro, PaidPerformancePanel } from "@/components/PaidPerformancePanel";
import { EvergreenCategoryEvidence } from "@/components/EvergreenCategoryEvidence";
import { evergreenEmptyDescription, isEvergreenCategory, shouldIndexCategoryFeed } from "@/lib/searchLandingPolicy";
import { SHOW_PUBLIC_CONFIDENCE } from "@/lib/publicConfidence";
import { getCorrectScoreCompanions } from "@/lib/marketPredictions";
import { companionKey } from "@/lib/correctScoreCompanion";

export async function generateMetadata(
  { params, searchParams }: { params: { category: string }; searchParams?: DiscoveryParams },
): Promise<Metadata> {
  const cat = SLUGS[params.category];
  if (!cat) return {};
  // Same resolved day as the page body, so cache() serves ONE query for both.
  const day = parseFeedDay(typeof searchParams?.date === "string" ? searchParams.date : undefined);
  const name = NAMES[cat];
  const dayText = feedDayText(day);
  // Only categories with a term behind them get one. VIP has measured demand
  // (720/mo, KD 50) and "banker" is a real, searched football-betting word;
  // Paid tier names remain their product names; public feeds receive distinct
  // market/intent language without claiming that every day has picks.
  const seoTitle = cat === "TODAY" ? "Football Predictions Today"
    : cat === "VIP" ? "VIP Predictions"
    : cat === "BANKER" ? (day === "yesterday" ? "Yesterday's Banker Predictions" : day === "tomorrow" ? "Banker Predictions Tomorrow" : day === "today" ? "Banker Predictions Today | Banker of the Day" : `Banker Predictions — ${feedDayTitle(day)}`)
    // Grounded in the term readers actually search, same approach as the
    // homepage hero: "Combo Bet Predictions", not the bare category name.
    : cat === "SAME_GAME_DOUBLE" ? "Combo Bet Predictions"
    // The two lines the feed holds are the searched terms; "Goals" alone is not.
    : cat === "GOALS" ? `Over 1.5 Goals & Total Goals Predictions ${feedDayTitle(day)}`
    : cat === "GENIUS" ? `Genius Football Tips ${feedDayTitle(day)}`
    : cat === "FEATURED" ? `Featured Football Betting Tips ${feedDayTitle(day)}`
    : name;
  const seoPhrase = cat === "TODAY" ? (day === "today" ? "today's predictions" : "football predictions")
    : cat === "VIP" ? "VIP predictions"
    : cat === "BANKER" ? "banker predictions"
    : cat === "SAME_GAME_DOUBLE" ? "combo bet predictions — two picks on the same match"
    : cat === "GOALS" ? "over 1.5 and total-goals predictions"
    : name.toLowerCase();
  const emptyDescription = cat === "TODAY"
    ? (day === "today" ? "Today's predictions are not published yet — check back soon for our latest football picks." : `No football predictions are published for ${dayText} yet. Check the other days for available picks.`)
    : `No ${seoPhrase} published yet — check back soon for our latest football predictions.`;
  // VIP and PREMIUM: one description every day, with no count in it. Search
  // results would otherwise say "No VIP predictions published yet" on a quiet
  // day, or how few there are on a light one, to readers deciding whether to
  // pay. The feed is indexed only on its default day, like every other feed.
  if (cat === "VIP" || cat === "PREMIUM") {
    return {
      title: seoTitle,
      description: `${cat === "PREMIUM" ? "Premium" : "VIP"} football predictions from ${SITE_NAME}: every pick clears ${cat === "PREMIUM" ? PREMIUM_CONFIDENCE_FLOOR : VIP_CONFIDENCE_FLOOR}% confidence or better, with the reasoning behind it. Football predictions updated daily.`,
      robots: day === "today" && !hasDiscoveryFilters(searchParams) ? undefined : { index: false, follow: true },
      alternates: { canonical: feedDayHref(params.category, day) },
    };
  }

  const rows = await getCategoryPredictions(cat, day);

  // Substantive evergreen guides stay discoverable on quiet days. One-off or
  // filtered feeds still avoid indexing empty/unstable match inventories.
  if (rows.length === 0) {
    return {
      title: seoTitle,
      description: day === "today" && isEvergreenCategory(cat) ? (evergreenEmptyDescription(cat) ?? emptyDescription) : emptyDescription,
      robots: shouldIndexCategoryFeed(cat, day, hasDiscoveryFilters(searchParams), false) ? undefined : { index: false, follow: true },
      alternates: { canonical: feedDayHref(params.category, day) },
    };
  }

  const sample = fixtureSample(
    rows.map((r) => ({
      homeTeam: r.homeTeam ?? r.fixture?.homeTeam?.name,
      awayTeam: r.awayTeam ?? r.fixture?.awayTeam?.name,
    })),
  );

  return {
    title: seoTitle,
    description: cat === "BANKER"
      ? `${rows.length} banker ${rows.length === 1 ? "prediction" : "predictions"} for ${dayText}. Sign up free to see the picks and reasoning. Review the selection method and past results.`
      : `${rows.length} ${day === "yesterday" ? "settled " : day !== "today" ? "upcoming " : cat === "TODAY" ? "of " : "live "}${seoPhrase} for ${dayText}${sample ? ` — including ${sample}` : ""}. Football predictions with confidence ratings, updated daily.`,
    // Relative query states change meaning every day: yesterday's URL becomes a
    // different slate after midnight. Keep them available for users and links,
    // but do not let search engines retain them as unstable landing pages.
    // The clean/default feed remains the indexable search destination.
    robots: shouldIndexCategoryFeed(cat, day, hasDiscoveryFilters(searchParams), true) ? undefined : { index: false, follow: true },
    alternates: { canonical: feedDayHref(params.category, day) },
  };
}

export default async function CategoryPage(
  { params, searchParams }: { params: { category: string }; searchParams?: DiscoveryParams },
) {
  const cat = SLUGS[params.category];
  if (!cat) return notFound();
  const day = parseFeedDay(typeof searchParams?.date === "string" ? searchParams.date : undefined);
  const showOutcomes = dayShowsOutcomes(day);
  const dateLabel = lagosDayLabel(feedDayOffset(day));

  const session = await getServerSession(authOptions);
  const viewer = await getViewerEntitlement();
  const canView = canViewCategory(cat, viewer.tier, viewer.status, viewer.role);
  // Buyers never get sold to: active VIP/Premium see no plan banner on a
  // category page. Everyone else meets it between tips and at the end of
  // the tips — never above the first pick (Voclain, 29 Dec 2026).
  const showPromo = !(viewer.status === "ACTIVE" && isPaidTier(viewer.tier));
  const midFeedPromo = showPromo ? <PromoBanner placement="predictions-category-mid" variant="compact" /> : undefined;

  const rows = await getCategoryPredictions(cat, day);
  const correctScores = (cat === "TODAY" || cat === "FEATURED") ? await getCorrectScoreCompanions(day) : null;

  const needsRegistration = !canView && cat === "BANKER" && !session?.user;
  // VIP and PREMIUM, for a reader who cannot see them: every day, yesterday
  // included, shows a subscribe cover instead of the list, and no match,
  // league, kickoff or pick reaches the markup. Nor does any number: the
  // masthead's picks, competitions and win rate, and the summary sentence's
  // count, are all left out, and the cover shows on a day with no picks as on
  // a day with six, so a quiet day never reads as "0 VIP picks" to a reader
  // deciding whether to pay. The past-results section is members-only too
  // (PaidResultsCover).
  const paidFeed = cat === "VIP" || cat === "PREMIUM";
  const paidCovered = paidFeed && !canView;
  // Subscriber-only detail, loaded only AFTER the entitlement decision above
  // and only for a reader who can view the feed: status, price and its
  // provenance, publication time, the reason a pick is here, and the record.
  const paidTier = cat === "PREMIUM" ? "PREMIUM" : "VIP";
  const [paidDetails, paidPerformance] = paidFeed && canView
    ? await Promise.all([loadPaidCardDetails(rows, paidTier), getPaidPerformance(paidTier)])
    : [null, null];
  const lockReason = needsRegistration
    ? "Sign up free to unlock this tip and full reasoning."
    : "Subscribe to VIP or Premium to unlock this tip and full reasoning.";

  // Badge reflects the feed being browsed, not necessarily the tip's stored
  // primary category — a tip can be cross-posted into multiple feeds.
  const shaped = rows.map((r) =>
    canView
      // showOutcomes is the ONLY day-dependent branch here. The gating below is
      // identical on all three days by construction — there is no second path.
      ? { ...r, category: cat, outcome: showOutcomes ? r.outcome : null, paid: paidDetails?.get(r.id) ?? null, correctScore: correctScores && r.marketType !== "CORRECT_SCORE" ? correctScores.get(companionKey(r as any) ?? "") ?? null : null }
      : {
          ...r,
          category: cat,
          outcome: showOutcomes ? r.outcome : null,
          pick: "LOCKED",
          reasoning: lockReason,
          matchPreview: null,
          confidence: null,
          odds: null,
          overUnder: null,
          locked: true,
          unlockHref: needsRegistration ? "/register" : "/pricing",
        },
  );

  // Published early picks now live under their own future day tabs.
  // All dates retain the exact same paid and registered-user protections.

  const slug = params.category;
  // Own codes on every category page except Today and Featured (Voclain,
  // 29 Dec 2026). Combo Bets feed is SAME_GAME_DOUBLE in the database.
  const bookingCategory: BookingCategory | null =
    cat === "TODAY" || cat === "FEATURED" ? null
    : cat === "SAME_GAME_DOUBLE" ? "COMBO_BETS"
    : (cat as BookingCategory);
  // TODAY's shared blurb says "every match happening today", which is the one
  // line that stops being true on the yesterday/tomorrow tabs. Every other
  // category describes what it selects, not when.
  const blurb = cat === "TODAY" && day !== "today" ? "Every match on that day's card." : BLURBS[cat];

  // The masthead's numbers, all read from the rows listed below (or the feed's
  // settled record, gated on sample size). A locked feed shows no confidence:
  // the number would describe picks the reader cannot see. A covered paid feed
  // shows no stats at all (see paidCovered).
  const record = await getCategoryTrackRecord(cat);
  const competitions = new Set(rows.map((r) => r.leagueApiId ?? r.leagueName ?? r.fixture?.league?.name).filter((v) => v != null)).size;
  const topConfidence = canView ? Math.max(0, ...rows.map((r) => r.confidence ?? 0)) : 0;
  const stats: { label: string; value: string; accent?: boolean }[] = [
    { label: shaped.length === 1 ? "Pick" : "Picks", value: String(shaped.length) },
    { label: competitions === 1 ? "Competition" : "Competitions", value: String(competitions) },
  ];
  if (SHOW_PUBLIC_CONFIDENCE && topConfidence > 0) stats.push({ label: "Top confidence", value: `${topConfidence}%` });
  if (record?.rate != null && (cat !== "BANKER" || record.decided >= MIN_SETTLED_SAMPLE_SIZE)) stats.push({ label: cat === "BANKER" ? "All-time win rate" : "Win rate", value: `${Math.round(record.rate * 100)}%`, accent: true });
  if (paidCovered) stats.length = 0;
  // url points at the match page, so the SportsEvent resolves to the one page
  // that collects every market for the fixture rather than to a feed — and one
  // event per fixture, since this feed lists a row per market.
  // None for a paid feed: this markup describes what a signed-out reader sees,
  // and a signed-out reader does not see a paid feed's matches.
  const eventRows = (paidFeed ? [] : rows)
    .map((r) => {
      const home = r.homeTeam ?? r.fixture?.homeTeam?.name;
      const away = r.awayTeam ?? r.fixture?.awayTeam?.name;
      if (!home || !away) return null;
      return {
        homeTeam: home,
        awayTeam: away,
        kickoff: r.kickoff ?? r.fixture?.kickoff ?? null,
        league: r.leagueName ?? r.fixture?.league?.name,
        leagueApiId: r.leagueApiId,
        homeTeamApiId: r.homeTeamApiId,
        awayTeamApiId: r.awayTeamApiId,
        market: r.market,
        pick: r.pick,
        confidence: r.confidence,
      };
    })
    .filter((f): f is NonNullable<typeof f> => f !== null);

  // Venue, crests, competition badge and fixture status for the markup — the
  // fields the feeds have never carried. One batched read for the whole page.
  const eventContext = await getFixtureEventContext(eventRows);

  // Gated as an ANONYMOUS visitor, not as the current session. This markup is
  // rendered into a page that is cached and crawled, so it must describe what a
  // signed-out reader sees; resolving it against `canView` would put a VIP pick
  // into the HTML of a page a subscriber happened to warm the cache for.
  const publiclyReadable = canViewCategory(cat, undefined, undefined, undefined);

  const events = sportsEventsForFixtures(
    eventRows.map((f) => ({
      ...f,
      ...(eventContext.get(matchKey(f) ?? "") ?? {}),
      publicPick: publiclyReadable ? { market: f.market, pick: f.pick, confidence: f.confidence } : null,
    })),
  );

  return (
    <div className="space-y-6 sm:space-y-8">
      <JsonLd
        data={[
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: "Predictions", path: "/predictions" },
            { name: NAMES[cat], path: `/predictions/${slug}` },
          ]),
          ...events,
        ]}
      />
      <CategoryMasthead
        kicker="Predictions"
        title={cat === "GOALS" && day === "today" ? "Total goals predictions today" : cat === "TODAY" ? (day === "today" ? "Football predictions today" : `Football predictions — ${feedDayTitle(day)}`) : cat === "BANKER" ? (day === "yesterday" ? "Yesterday's banker predictions" : day === "tomorrow" ? "Banker predictions tomorrow" : day === "today" ? "Banker predictions today" : `Banker predictions — ${feedDayTitle(day)}`) : NAMES[cat]}
        blurb={blurb}
        dateLabel={`${dateLabel} · West Africa Time`}
        stats={stats}
        actions={
          <>
            <FollowButton targetType="CATEGORY" targetKey={cat} label={`${NAMES[cat]} tips`} />
            {!canView && (cat === "VIP" || cat === "PREMIUM") && (
              <Link href="/pricing" className="inline-flex items-center gap-2 rounded-xl bg-brand px-4 py-2 text-sm font-black text-on-brand transition hover:bg-brand-dark">
                Unlock {cat === "VIP" ? "VIP" : "Premium"}
              </Link>
            )}
            {needsRegistration && (
              <Link href="/register" className="inline-flex items-center gap-2 rounded-xl bg-brand px-4 py-2 text-sm font-black text-on-brand transition hover:bg-brand-dark">
                Sign up free
              </Link>
            )}
          </>
        }
      />

      {/* Logged-out Banker: say plainly at the top that the gate is a free
          account, not payment (Voclain, 29 Dec 2026). */}
      {needsRegistration && <BankerFreeUnlockBanner />}

      {/* Above the day filter and the grid: the count the header used to carry,
          as a sentence that says what this feed is and how many picks are in
          it for the day being browsed. */}
      {!paidCovered && (
      <AnswerSummary
        text={categorySummary({
          name: NAMES[cat],
          // TODAY's shared blurb says "every match happening today", which is
          // the one line that stops being true on the yesterday/tomorrow tabs.
          // Every other category describes what it selects, not when.
          blurb,
          pickCount: shaped.length,
          day,
        })}
      />
      )}

      {/* The broad free feeds point on to the market pages, one compact line. */}
      {(cat === "TODAY" || cat === "FEATURED" || cat === "GENIUS") && <MarketChips />}

      {/* Ads are IN the feed now, between groups of picks, rather than in a
          single band under it — see feedAdPositions in src/lib/ads.ts for the
          counts and AdPlacements.tsx for the rule they follow. The foot band
          is gone rather than kept: three insertions plus a fourth underneath
          would be four ads on one feed. */}
      <FeedDayTabs basePath={`/predictions/${slug}`} active={day} />
      {canView && <PredictionDiscovery params={searchParams} basePath={`/predictions/${slug}`} category={cat} fallbackDay={day} results={hasDiscoveryFilters(searchParams)} />}
      {/* Booking codes at the top, just before the first tip (Voclain, 29 Dec 2026). */}
      {day === "today" && bookingCategory && <BookingCodesStrip category={bookingCategory} />}
      {canView && hasDiscoveryFilters(searchParams) ? null : cat === "TODAY" ? (
        <>
          <TodayPredictionsGuide dateLabel={dateLabel} day={day} />
          <CategoryPredictionsList category={cat} rows={shaped as any} withAds showCorrectScore midFeedPromo={midFeedPromo} />
        </>
      ) : (
        // Every other feed offers Detailed (the card grid) and Compact (the
        // Today table). Both are rendered here, on the server, from the same
        // shaped rows; the client switch only chooses which one to mount.
        paidCovered ? (
          <div className="space-y-4">
              <PaidFeedCover
              tier={cat === "PREMIUM" ? "Premium" : "VIP"}
              floor={cat === "PREMIUM" ? PREMIUM_CONFIDENCE_FLOOR : VIP_CONFIDENCE_FLOOR}
              signedIn={!!session?.user}
              path={feedDayHref(slug, day)}
            />
          </div>
        ) : (
        <PredictionViewSwitch

          intro={cat === "BANKER" ? <BankerPredictionsIntro /> : paidFeed ? <PaidFeedIntro tier={cat === "PREMIUM" ? "Premium" : "VIP"} /> : null}
          detailed={<CategoryPredictionsList category={cat} rows={shaped as any} withAds view="detailed" showCorrectScore={cat === "FEATURED"} midFeedPromo={midFeedPromo} />}
          compact={<CategoryPredictionsList category={cat} rows={shaped as any} withAds view="compact" showCorrectScore={cat === "FEATURED"} midFeedPromo={midFeedPromo} />}
        />
        )
      )}

      {/* End of the tips: the full plan banner, then Telegram. Both used to
          sit above the first pick and pushed the tips down the page. */}
      {showPromo && !paidCovered && <PromoBanner placement="predictions-category-end" />}
      <TelegramBanner />

      {day === "today" && (cat === "GENIUS" || cat === "FEATURED" || cat === "GOALS") && <EvergreenCategoryEvidence category={cat} />}
      {paidPerformance && <PaidPerformancePanel tier={cat === "PREMIUM" ? "Premium" : "VIP"} perf={paidPerformance} />}
      {cat === "BANKER" && <BankerPredictionsEvidence record={record} />}
      {cat === "TODAY" && <TodayPredictionsEvidence day={day} />}

      {/* The feed's own track record, last on the page: a list of past days,
          each read only when a reader opens it (src/lib/feedResults.ts). */}
      {paidFeed && !canView ? (
        <PaidResultsCover tier={cat === "PREMIUM" ? "Premium" : "VIP"} signedIn={!!session?.user} />
      ) : (cat === "VIP" || cat === "PREMIUM" || cat === "BANKER") && (
        <FeedResults
          category={cat}
          name={CATEGORY_CHIP_LABELS[cat]}
          firstDay={firstResultsDay()}
          unlockHref={cat === "BANKER" ? "/register" : "/pricing"}
          unlockLabel={cat === "BANKER" ? "Sign up free to see the picks" : `Unlock ${CATEGORY_CHIP_LABELS[cat]}`}
        />
      )}
    </div>
  );
}
