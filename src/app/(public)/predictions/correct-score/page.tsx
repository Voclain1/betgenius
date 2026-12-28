import type { Metadata } from "next";
import { PredictionViewSwitch } from "@/components/PredictionViewSwitch";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { getViewerEntitlement } from "@/lib/viewerEntitlement";
import { canViewCategory, presentedCategory } from "@/lib/access";
import type { PredictionCategory } from "@/lib/enums";
import { getCorrectScorePredictions } from "@/lib/marketPredictions";
import { dayShowsOutcomes, feedDayHref, parseFeedDay } from "@/lib/categoryPredictions";
import { CategoryPredictionsList } from "@/components/CategoryPredictionsList";
import { FeedDayTabs } from "@/components/FeedDayTabs";
import { CategoryMasthead } from "@/components/CategoryMasthead";
import { lagosDayLabel } from "@/lib/lagosDate";
import { feedDayOffset, feedDayText, feedDayTitle } from "@/lib/feedDays";
import { JsonLd, breadcrumbJsonLd, fixtureSample, sportsEventsForFixtures } from "@/lib/seo";
import { MarketChips } from "@/components/MarketChips";
import { shouldIndexMarketHub } from "@/lib/searchLandingPolicy";

const PATH = "/predictions/correct-score";

export async function generateMetadata({ searchParams }: { searchParams?: { date?: string } }): Promise<Metadata> {
  const day = parseFeedDay(searchParams?.date);
  const rows = await getCorrectScorePredictions(day);
  const sample = fixtureSample(rows.map((row) => ({
    homeTeam: row.homeTeam ?? row.fixture?.homeTeam?.name,
    awayTeam: row.awayTeam ?? row.fixture?.awayTeam?.name,
  })));
  return {
    title: `Correct Score Predictions ${feedDayTitle(day)}`,
    description: rows.length
      ? `${rows.length} correct score predictions for ${feedDayText(day)}${sample ? `, including ${sample}` : ""}. Exact scoreline picks with match evidence — high variance, never guaranteed.`
      : `Correct score predictions for today with honest high-variance guidance. Exact scorelines appear when published; no score is ever guaranteed.`,
    robots: shouldIndexMarketHub(day) ? undefined : { index: false, follow: true },
    alternates: { canonical: feedDayHref("correct-score", day) },
  };
}

export default async function CorrectScorePage({ searchParams }: { searchParams?: { date?: string } }) {
  const day = parseFeedDay(searchParams?.date);
  const showOutcomes = dayShowsOutcomes(day);
  const [rows, session, viewer] = await Promise.all([
    getCorrectScorePredictions(day),
    getServerSession(authOptions),
    getViewerEntitlement(),
  ]);

  const shaped = rows.map((row) => {
    const categories = row.categories.map((item) => item.category as PredictionCategory);
    const gateCategory = categories.find((category) => canViewCategory(category, viewer.tier, viewer.status, viewer.role))
      ?? presentedCategory(row.category, categories);
    const canView = canViewCategory(gateCategory, viewer.tier, viewer.status, viewer.role);
    // The chip shows a free category whenever the row has one (presentedCategory).
    const category = presentedCategory(row.category, categories);
    if (canView) return { ...row, category, outcome: showOutcomes ? row.outcome : null };
    const needsRegistration = gateCategory === "BANKER" && !session?.user;
    return {
      ...row,
      category,
      outcome: showOutcomes ? row.outcome : null,
      pick: "LOCKED",
      reasoning: needsRegistration
        ? "Sign up free to unlock this tip and full reasoning."
        : "Subscribe to VIP or Premium to unlock this tip and full reasoning.",
      matchPreview: null,
      confidence: null,
      odds: null,
      locked: true,
    };
  });

  const eventRows = rows.map((row) => {
    const homeTeam = row.homeTeam ?? row.fixture?.homeTeam?.name;
    const awayTeam = row.awayTeam ?? row.fixture?.awayTeam?.name;
    if (!homeTeam || !awayTeam) return null;
    const categories = row.categories.map((item) => item.category as PredictionCategory);
    const publiclyReadable = categories.some((category) => canViewCategory(category))
      || canViewCategory(presentedCategory(row.category, categories));
    return {
      homeTeam,
      awayTeam,
      kickoff: row.kickoff ?? row.fixture?.kickoff ?? null,
      league: row.leagueName ?? row.fixture?.league?.name,
      leagueApiId: row.leagueApiId,
      homeTeamApiId: row.homeTeamApiId,
      awayTeamApiId: row.awayTeamApiId,
      market: row.market,
      pick: row.pick,
      confidence: row.confidence,
      publicPick: publiclyReadable ? { market: row.market, pick: row.pick, confidence: row.confidence } : null,
    };
  }).filter((row): row is NonNullable<typeof row> => row !== null);

  return (
    <div className="space-y-6">
      <JsonLd data={[
        breadcrumbJsonLd([
          { name: "Home", path: "/" },
          { name: "Predictions", path: "/predictions" },
          { name: "Correct Score", path: PATH },
        ]),
        ...sportsEventsForFixtures(eventRows),
      ]} />
      <CategoryMasthead
        kicker="Market guide"
        title={`Correct score predictions ${feedDayText(day)}`}
        blurb={<>{rows.length} exact-scoreline {rows.length === 1 ? "pick is" : "picks are"} published for the chosen day. Correct score is the hardest market to call — even the most likely scoreline usually lands only about one time in eight to ten. Stake small, never chase it.</>}
        dateLabel={`${lagosDayLabel(feedDayOffset(day))} · West Africa Time`}
        stats={[
          { label: rows.length === 1 ? "Pick" : "Picks", value: String(rows.length) },
          { label: "Competitions", value: String(new Set(rows.map((r) => r.leagueApiId ?? r.leagueName)).size) },
        ]}
      />
      <MarketChips active="CORRECT_SCORE" />
      <PredictionViewSwitch
        tabs={<FeedDayTabs basePath={PATH} active={day} />}
        intro={<p className="rounded-2xl border border-brand-border bg-brand-card px-4 py-3 text-sm leading-6 text-gray-300"><strong className="text-gray-100">Read this first:</strong> anyone selling guaranteed correct scores or fixed matches is running a scam. These are statistical scoreline calls with reasoning, settled in public like every BetGenius pick. 18+.</p>}
        detailed={<CategoryPredictionsList category="FEATURED" rows={shaped as any} withAds view="detailed" />}
        compact={<CategoryPredictionsList category="FEATURED" rows={shaped as any} withAds view="compact" />}
      />
    </div>
  );
}
