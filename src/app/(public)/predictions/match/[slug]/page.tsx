import { MatchEvidenceGuide } from "@/components/MatchEvidenceGuide";
import { PromoBanner } from "@/components/PromoBanners";
import { PublishedMarketComparison } from "@/components/PublishedMarketComparison";
import { identityDigest } from "@/lib/predictionExplanation";
import { lockedPredictionView, rowViewable } from "@/lib/lockedPrediction";
import { MatchLineupsBody, hasConfirmedLineups } from "@/components/MatchLineups";
import { LineupsNewsTabs } from "@/components/LineupsNewsTabs";
import { MatchOddsPanel } from "@/components/MatchOddsPanel";
import type { FixtureOdds } from "@/lib/odds";
import { cupSupports } from "@/lib/cupConfig";
import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";
import { resolvePreviewBySlug, previewEvidenceFor } from "@/lib/matchPreview";
import { matchPageIndexable, matchPreviewMode } from "@/lib/matchIndexability";
import { MatchPreviewPage } from "@/components/MatchPreviewPage";
import Link from "next/link";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { FollowButton } from "@/components/FollowButton";
import { TeamCrest } from "@/components/TeamCrest";
import { Bell } from "lucide-react";
import { canViewCategory, presentedCategory } from "@/lib/access";
import { getViewerEntitlement } from "@/lib/viewerEntitlement";
import { PredictionCard } from "@/components/PredictionCard";
import { MatchMasthead } from "@/components/MatchMasthead";
import { PremiumPanel } from "@/components/PremiumPanel";
import { MatchRecentResults } from "@/components/MatchRecentResults";
import { MatchSectionNav } from "@/components/MatchSectionNav";
import { parseStoredContext } from "@/lib/ai/context";
import { evidenceClaimIssues } from "@/lib/ai/evidenceClaims";
import { removeSentences, unsupportedStaffSentences, type StaffContext } from "@/lib/ai/staffClaims";
import type { TeamCoach } from "@/lib/enrichment";
import { competitionStage, KNOCKOUT_TIE } from "@/lib/ai/competitionStage";
import { parseAnalysis } from "@/lib/predictionAnalysis";
import { buildMatchFacts, isMatchFactsEmpty, teamNewsState } from "@/lib/matchFacts";
import { MatchVerdict } from "@/components/MatchVerdict";
import { KeyFactors } from "@/components/KeyFactors";
import { TeamNewsBody } from "@/components/TeamNewsPanel";
import { MatchStatsComparison } from "@/components/MatchStatsComparison";
import { MatchStandingsContext } from "@/components/MatchStandingsContext";
import { MatchH2HSummary } from "@/components/MatchH2HSummary";
import { MatchKeyPlayers } from "@/components/MatchKeyPlayers";
import { Prose } from "@/components/Prose";
import { MatchPageFooterLinks } from "@/components/MatchPageFooterLinks";
import { MatchTrackRecord } from "@/components/MatchTrackRecord";
import { marketPathways } from "@/lib/contextualLinks";
import { getPublishedByMatchSlug, getMatchTeamDigests, getH2HMeetings, getFixtureDetail, getFixtureEventContext, getMatchEditorialEvidence, getTeamMatchEnrichment, getLeagueEnrichment, getMatchOdds, getTeamFixtureHistories } from "@/lib/predictionScope";
import { h2hSlug } from "@/lib/slug";
import { JsonLd, breadcrumbJsonLd, sportsEventJsonLd, matchTitle, matchDescription, matchPreviewTitle, matchPreviewDescription } from "@/lib/seo";
import { assessMatchEvidence } from "@/lib/matchEvidence";
import type { PredictionCategory } from "@/lib/enums";
import { AdHalfBanner, AdLeaderboard, AdNativeBand, AdRectangle, WithAdRail } from "@/components/ads/AdPlacements";
import { EditorialAttribution } from "@/components/EditorialAttribution";
import { LeagueBadge } from "@/components/LeagueBadge";
import { MatchFormGoals } from "@/components/matchcentre/MatchFormGoals";
import { MatchResultPanel } from "@/components/matchcentre/MatchResultPanel";
import { formSource, h2hWindow, matchState, readFixtureResult, tableContext } from "@/lib/matchCentre";
import { getPersonalization } from "@/lib/personalizationData";
import { DEFAULT_TIMEZONE, kickoffInZone } from "@/lib/personalization";

/**
 * Everything both generateMetadata and the page body need, assembled once.
 *
 * Next runs generateMetadata and the component separately, so without this the
 * indexability decision and the rendered page could be computed from two
 * different reads. Every underlying getter is React-cache()d, so calling this
 * twice per request costs one set of queries.
 *
 * The `publicTopPick` here is resolved as an ANONYMOUS visitor, deliberately:
 * metadata is one document per URL, served to crawlers and logged-out readers
 * alike, so a VIP-gated pick must never reach a meta description.
 */
async function loadMatch(slug: string) {
  const { rows, match } = await getPublishedByMatchSlug(slug);
  if (!match) return { rows, match: null as null, evidence: null, publicTopPick: null, digests: null, h2hMeetings: [] as never[] };

  const [digests, h2hMeetings] = await Promise.all([
    getMatchTeamDigests(match.homeTeamApiId, match.awayTeamApiId, match.leagueApiId),
    getH2HMeetings(match.homeTeamApiId, match.awayTeamApiId),
  ]);

  const publicRow = rows.find((r) => rowViewable(r, canViewCategory(presentedCategory(r.category, r.categories), undefined, undefined, undefined), c => canViewCategory(c as PredictionCategory, undefined, undefined, undefined))) ?? null;

  const evidence = assessMatchEvidence({
    homeDigest: digests.home,
    awayDigest: digests.away,
    standings: digests.standings,
    homeTeamApiId: match.homeTeamApiId,
    awayTeamApiId: match.awayTeamApiId,
    h2hMeetings,
    matchPreview: rows.find((r) => r.matchPreview)?.matchPreview ?? null,
    analysisJson: rows.find((r) => r.analysisJson)?.analysisJson ?? null,
  });

  return {
    rows,
    match,
    evidence,
    digests,
    h2hMeetings,
    publicTopPick: publicRow ? { market: publicRow.market, pick: publicRow.pick, confidence: publicRow.confidence } : null,
  };
}

/**
 * Pre-prediction state (issue #237). Only consulted when no published row owns
 * the slug. Evidence comes from previewEvidenceFor — the same function the
 * sitemap uses — and the robots decision from matchPageIndexable.
 */
async function loadPreview(slug: string) {
  const resolution = await resolvePreviewBySlug(slug);
  if (resolution.kind === "redirect") permanentRedirect(`/predictions/match/${resolution.to}`);
  if (resolution.kind !== "preview") return null;
  const evidence = (await previewEvidenceFor([resolution.fixture])).get(resolution.fixture.fixtureApiId)!;
  const decision = matchPageIndexable({
    state: "preview", evidenceSubstantive: evidence.evidence.substantive, mode: matchPreviewMode(),
    kickoff: resolution.fixture.kickoff, now: new Date(), leagueApiId: resolution.fixture.leagueApiId,
  });
  return { fixture: resolution.fixture, evidence, indexable: decision.indexable };
}

export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  const { rows, match } = await loadMatch(params.slug);

  if (!match) {
    const preview = await loadPreview(params.slug);
    if (preview) {
      const f = preview.fixture;
      return {
        title: matchPreviewTitle(f),
        description: matchPreviewDescription({ homeTeam: f.homeTeam, awayTeam: f.awayTeam, leagueName: f.leagueName, kickoff: f.kickoff }),
        alternates: { canonical: `/predictions/match/${params.slug}` },
        ...(preview.indexable ? {} : { robots: { index: false, follow: true } }),
      };
    }
    return {
      title: "Match predictions",
      description: "No predictions published for this match — check back soon for our latest football predictions.",
      robots: { index: false, follow: true },
      alternates: { canonical: `/predictions/match/${params.slug}` },
    };
  }

  const { evidence, publicTopPick } = await loadMatch(params.slug);
  const settled = rows.find((row) => row.finalHomeScore != null && row.finalAwayScore != null);

  return {
    title: matchTitle(match),
    description: matchDescription({
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      leagueName: match.leagueName,
      kickoff: match.kickoff,
      topPick: publicTopPick,
      marketCount: rows.length,
      finalScore: settled ? { home: settled.finalHomeScore!, away: settled.finalAwayScore! } : null,
    }),
    alternates: { canonical: `/predictions/match/${params.slug}` },
    // Evidence-gated indexing. A page below the bar still renders in full and
    // still passes link equity (follow) — it just doesn't ask to rank until it
    // carries enough verified content to be worth ranking. See
    // src/lib/matchEvidence.ts for the signals and the threshold.
    // Same decision the sitemap makes (src/lib/matchIndexability.ts).
    ...(evidence && !matchPageIndexable({ state: "published", evidenceSubstantive: evidence.substantive, mode: matchPreviewMode(), kickoff: match.kickoff, now: new Date(), leagueApiId: match.leagueApiId }).indexable
      ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function MatchPage({ params }: { params: { slug: string } }) {
  const { rows, match, digests, h2hMeetings, publicTopPick } = await loadMatch(params.slug);

  if (!match) {
    const preview = await loadPreview(params.slug);
    if (preview) return <MatchPreviewPage fixture={preview.fixture} slug={params.slug} evidenceUpdatedAt={preview.evidence.lastModified} />;
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Match predictions</h1>
        <div className="card text-gray-400">
          No published predictions for this match.{" "}
          <Link href="/predictions/today" className="text-brand hover:underline">
            See today&apos;s tips →
          </Link>
        </div>
      </div>
    );
  }

  const session = await getServerSession(authOptions);
  const viewer = await getViewerEntitlement();
  // Gated per row on its own category, exactly as the league/team/category
  // pages do — a VIP market on an otherwise-free match stays visible as a
  // locked row rather than disappearing, so the reader can see the market
  // exists and what it would cost to read it.
  const editorialRows = await getMatchEditorialEvidence(params.slug);
  // Current coaches from the squad/coach cache. Prose naming any other manager
  // is a stale model memory, and that sentence is dropped before display.
  const [homeTeamCache, awayTeamCache] = await Promise.all([getTeamMatchEnrichment(match.homeTeamApiId), getTeamMatchEnrichment(match.awayTeamApiId)]);
  const coachOf = (row: typeof homeTeamCache) => (row?.coachJson as unknown as TeamCoach | null)?.name ?? null;
  const staffCtx = (stored: ReturnType<typeof parseStoredContext>): StaffContext => ({
    coaches: [coachOf(homeTeamCache), coachOf(awayTeamCache), stored?.teams.home.coach?.name, stored?.teams.away.coach?.name],
    teams: [match.homeTeam, match.awayTeam, ...[stored?.teams.home, stored?.teams.away, digests?.home, digests?.away].flatMap((t) => (t?.last5 ?? []).map((f) => f.opponent))],
  });
  const editorialById = new Map(editorialRows.map(r => [r.id, r.aiJob]));
  const shaped = rows.map((row) => {
    const r = { ...row, category: presentedCategory(row.category, row.categories) };
    const canView = rowViewable(r, canViewCategory(r.category, viewer.tier, viewer.status, viewer.role), c => canViewCategory(c as PredictionCategory, viewer.tier, viewer.status, viewer.role));
    const digest = parseStoredContext(editorialById.get(r.id)?.context);
    // A sentence that contradicts the evidence is dropped and the rest of the
    // prose kept: a stale manager name (checked against the current coaches),
    // an H2H count that disagrees with the stored generation evidence (never a
    // newer cache), or knockout-tie wording for a fixture that is not one.
    // Nothing is announced to the reader; the published pick is untouched.
    const ctx = staffCtx(digest);
    const draftIssues = digest ? evidenceClaimIssues(digest, [r.matchPreview, r.reasoning, ...(parseAnalysis(r.analysisJson)?.keyFactors ?? [])].filter(Boolean).join("\n")) : [];
    const nonKnockout = !!digest?.fixture.round && competitionStage(digest.fixture) !== "knockout";
    const clean = (text: string) => {
      const bad = new Set(unsupportedStaffSentences(text, ctx));
      if (digest) for (const issue of evidenceClaimIssues(digest, text)) bad.add(issue.claim);
      for (const issue of draftIssues) if (text.includes(issue.claim)) bad.add(issue.claim);
      if (nonKnockout) for (const s of text.split(/(?<=[.!?])\s+|\n+/)) if (KNOCKOUT_TIE.test(s)) bad.add(s);
      return removeSentences(text, bad);
    };
    const factors = parseAnalysis(r.analysisJson)?.keyFactors.map(clean).filter(Boolean);
    const cleaned = {
      ...r,
      reasoning: clean(r.reasoning),
      matchPreview: r.matchPreview && clean(r.matchPreview),
      analysisJson: factors?.length ? { v: 1, keyFactors: factors } : null,
    };
    return canView
      ? cleaned
      : { ...lockedPredictionView(r), reasoning: "Subscribe to unlock this tip and full reasoning.", overUnder: null, outcome: null, locked: true } as unknown as typeof cleaned & { locked: true };
  });

  // The one preview worth showing at the top: the highest-confidence row the
  // reader can actually read (rows are already confidence-ordered).
  const preview = shaped.find((r) => !("locked" in r && r.locked) && r.matchPreview)?.matchPreview ?? null;

  // A settled row carries the match's final score; the masthead shows it in
  // place of the kickoff time without waiting on the live feed.
  const settled = rows.find((r) => r.finalHomeScore != null && r.finalAwayScore != null);
  const finalScore = settled ? { home: settled.finalHomeScore!, away: settled.finalAwayScore! } : null;
  const lockedCount = shaped.filter((r) => "locked" in r && r.locked).length;
  const h2hPair = h2hSlug(match.homeTeam, match.awayTeam);
  const h2hLink = h2hPair ? `/predictions/h2h/${h2hPair}` : null;

  // The headline call and the key factors both come from the strongest row the
  // reader is entitled to see. Reusing `shaped` (not `rows`) is what keeps a
  // locked VIP pick from leaking into the verdict at the top of the page.
  const topRow = shaped.find((r) => !("locked" in r && r.locked)) ?? null;

  // Read from the cron-filled enrichment caches by loadMatch above — no
  // api-football call happens on this page.
  const { home: currentHomeDigest, away: currentAwayDigest, standings } = digests!;
  const highlightedJob = topRow ? editorialById.get(topRow.id) : null;
  const candidateContext = parseStoredContext(highlightedJob?.context);
  const original = candidateContext && highlightedJob && topRow?.publishedAt && highlightedJob.createdAt <= topRow.publishedAt && highlightedJob.createdAt <= new Date() && highlightedJob.createdAt < match.kickoff &&
    identityDigest(candidateContext.teams.home, match.homeTeamApiId) && identityDigest(candidateContext.teams.away, match.awayTeamApiId) ? candidateContext : null;
  const homeDigest = identityDigest(original?.teams.home ?? currentHomeDigest, match.homeTeamApiId);
  const awayDigest = identityDigest(original?.teams.away ?? currentAwayDigest, match.awayTeamApiId);
  const evidenceMeetings = original ? original.h2h?.meetings ?? [] : h2hMeetings;
  const comparisonContexts = new Map(shaped.filter(r => !("locked" in r && r.locked)).map(r => {
    const job = editorialById.get(r.id);
    const context = parseStoredContext(job?.context);
    const valid = context && job && r.publishedAt && job.createdAt <= r.publishedAt && job.createdAt <= new Date() && job.createdAt < match.kickoff && identityDigest(context.teams.home, match.homeTeamApiId) && identityDigest(context.teams.away, match.awayTeamApiId);
    return [r.id, { home: identityDigest(valid ? context.teams.home : currentHomeDigest, match.homeTeamApiId), away: identityDigest(valid ? context.teams.away : currentAwayDigest, match.awayTeamApiId), recordedAt: valid ? job.createdAt : null }];
  }));
  const hasForm = !!(homeDigest?.last5.length || awayDigest?.last5.length);
  const hasNews = teamNewsState(currentHomeDigest).kind !== "unavailable" || teamNewsState(currentAwayDigest).kind !== "unavailable";
  const hasStats = !isMatchFactsEmpty(buildMatchFacts(homeDigest, awayDigest));
  const [homeCache, awayCache, leagueCache, histories] = await Promise.all([
    getTeamMatchEnrichment(match.homeTeamApiId), getTeamMatchEnrichment(match.awayTeamApiId), getLeagueEnrichment(match.leagueApiId),
    getTeamFixtureHistories([match.homeTeamApiId, match.awayTeamApiId]),
  ]);
  const stamp = (date: Date | null | undefined) => date ? date.toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }) + " WAT" : "not available";


  // Venue for the structured data, from the same cached row the masthead
  // renders, so the markup can't describe a different ground than the page.
  const [fixtureDetail, oddsCache] = await Promise.all([getFixtureDetail(match.matchKey), getMatchOdds(match.matchKey)]);
  const detail = (fixtureDetail?.detailJson as { venue?: string | null; city?: string | null; round?: string | null; referee?: string | null; lineups?: unknown } | null) ?? null;

  // Crests, competition badge and ingested fixture status for the structured
  // data. Venue is NOT taken from here — `detail` above is already the correct,
  // fixture-specific source on this page, and this read only fills the fields
  // the match page never had.
  const eventContext = (
    await getFixtureEventContext([
      { homeTeamApiId: match.homeTeamApiId, awayTeamApiId: match.awayTeamApiId, kickoff: match.kickoff, leagueApiId: match.leagueApiId },
    ])
  ).get(match.matchKey ?? "");

  // ---- Sprint 02: Match Centre data. All from caches already read above. ----
  // The provider's result record (status, half-time, events, statistics),
  // captured by settlement / the fixture refresh — never fetched here.
  const result = readFixtureResult((detail as { result?: unknown } | null)?.result, fixtureDetail?.fixtureApiId ?? null);
  const state = matchState({ statusShort: result?.status ?? eventContext?.statusShort ?? null, finalScore, kickoff: match.kickoff });
  // The signed-in reader's own timezone (Sprint 01 preferences); WAT otherwise.
  const timeZone = session?.user?.id ? (await getPersonalization(session.user.id as string)).timezone : DEFAULT_TIMEZONE;
  const localKickoff = timeZone !== DEFAULT_TIMEZONE ? kickoffInZone(match.kickoff, timeZone) : null;
  const source =
    match.homeTeamApiId != null && match.awayTeamApiId != null
      ? formSource({
          homeHistory: histories.get(match.homeTeamApiId),
          awayHistory: histories.get(match.awayTeamApiId),
          homeTeamApiId: match.homeTeamApiId,
          awayTeamApiId: match.awayTeamApiId,
          homeTeam: match.homeTeam,
          awayTeam: match.awayTeam,
          kickoff: match.kickoff,
          leagueApiId: match.leagueApiId,
          leagueName: match.leagueName,
        })
      : null;
  const hasFormGoals = !!source && (source.ALL.home.length > 0 || source.ALL.away.length > 0);
  const hasTable = tableContext(standings, match.homeTeamApiId, match.awayTeamApiId).kind === "table";
  const hasH2H = match.homeTeamApiId != null && match.awayTeamApiId != null && h2hWindow(evidenceMeetings, match.homeTeamApiId, match.awayTeamApiId, 10, match.kickoff).played > 0;
  const showResult = state !== "scheduled" && state !== "live" && (state !== "unknown" || !!finalScore);
  // What this page cannot show, said plainly rather than left as an absence.
  const missing = [
    !hasFormGoals && "recent form and scoring (no verified fixture history cached for these teams)",
    !hasH2H && "head-to-head (no recorded meetings before kickoff)",
    !hasTable && "league table (no table for this competition, or the teams are not in it)",
  ].filter((x): x is string => !!x);
  const season = leagueCache?.season ? `${leagueCache.season}/${String(leagueCache.season + 1).slice(-2)}` : null;
  const sections = [
    ...(showResult ? [{ id: "result", label: state === "finished" ? "Result" : "Status" }] : []),
    ...(topRow ? [{ id: "verdict", label: "Verdict" }] : []),
    ...(preview ? [{ id: "preview", label: "Preview" }] : []),
    ...(topRow && parseAnalysis(topRow.analysisJson) ? [{ id: "key-factors", label: "Key factors" }] : []),
    ...(hasForm ? [{ id: "form", label: "Recent form" }] : []),
    ...(hasFormGoals ? [{ id: "form-goals", label: "Form & goals" }] : []),
    { id: "lineups", label: hasNews ? "Lineups & news" : "Lineups" },
    ...(hasStats ? [{ id: "stats", label: "Statistics" }] : []),
    ...(hasTable ? [{ id: "table-context", label: "Table" }] : []),
    ...(hasH2H ? [{ id: "h2h", label: "H2H" }] : []),
    { id: "odds", label: "Odds" },
    { id: "markets", label: "Published picks" },
  ];

  const lineupsBody = <MatchLineupsBody raw={detail?.lineups} fixtureApiId={fixtureDetail?.fixtureApiId ?? null} homeId={match.homeTeamApiId} awayId={match.awayTeamApiId} kickoff={match.kickoff} supported={cupSupports(match.leagueApiId, "lineups")} />;

  // Publication time is distinct from the original evidence and cache-fetch
  // timestamps above. A refreshed cache does not create an editorial update.
  const publishedAt = rows.reduce<Date | null>((a, r) => (r.publishedAt && (!a || r.publishedAt > a) ? r.publishedAt : a), null);

  return (
    // The one page on the site deep enough to carry a rail. See AdRail for the
    // width arithmetic and for why it only exists at xl and above.
    <WithAdRail unit="skyscraper">
    <div className="space-y-8 [&_[id]]:scroll-mt-36">
      <JsonLd
        data={[
          breadcrumbJsonLd([
            { name: "Home", path: "/" },
            { name: "Predictions", path: "/predictions" },
            { name: `${match.homeTeam} vs ${match.awayTeam}`, path: `/predictions/match/${params.slug}` },
          ]),
          sportsEventJsonLd({
            homeTeam: match.homeTeam,
            awayTeam: match.awayTeam,
            kickoff: match.kickoff,
            league: match.leagueName,
            leagueApiId: match.leagueApiId,
            leagueLogo: eventContext?.leagueLogo ?? null,
            homeTeamApiId: match.homeTeamApiId,
            awayTeamApiId: match.awayTeamApiId,
            homeTeamLogo: eventContext?.homeTeamLogo ?? null,
            awayTeamLogo: eventContext?.awayTeamLogo ?? null,
            statusShort: eventContext?.statusShort ?? result?.status ?? null,
            // The SAME string the meta description carries, built from the
            // SAME anonymously-resolved publicTopPick that loadMatch computes
            // for generateMetadata. JSON-LD is served to crawlers and
            // signed-out readers alike, so it must never see a pick the meta
            // tag would refuse to print — reusing publicTopPick rather than
            // re-deriving one is what guarantees that.
            description: matchDescription({
              homeTeam: match.homeTeam,
              awayTeam: match.awayTeam,
              leagueName: match.leagueName,
              kickoff: match.kickoff,
              topPick: publicTopPick,
              marketCount: rows.length,
            }),
            url: `/predictions/match/${params.slug}`,
            venue: detail?.venue ?? null,
            city: detail?.city ?? null,
            datePublished: publishedAt,
            dateModified: rows.reduce<Date | null>((a, r) => (!a || r.publishedAt! > a ? r.publishedAt! : a), null) ?? publishedAt,
          }),
        ]}
      />

      <MatchMasthead
        homeTeam={match.homeTeam}
        awayTeam={match.awayTeam}
        homeTeamApiId={match.homeTeamApiId}
        awayTeamApiId={match.awayTeamApiId}
        kickoff={match.kickoff}
        leagueName={match.leagueName}
        leagueApiId={match.leagueApiId}
        round={detail?.round}
        venue={detail?.venue}
        city={detail?.city}
        referee={detail?.referee}
        finalScore={finalScore}
        statusCode={result?.status ?? null}
        halftime={state === "finished" ? result?.halftime ?? null : null}
        localKickoff={localKickoff}
        season={season}
        follow={
          <>
            {/* One compact row: crest + "Follow" per team, then the match.
                The full names are in each button's label and tooltip. */}
            {match.homeTeamApiId != null && <FollowButton targetType="TEAM" targetKey={String(match.homeTeamApiId)} label={match.homeTeam} subject={match.homeTeam} short="" icon={<TeamCrest teamApiId={match.homeTeamApiId} name={match.homeTeam} size={16} />} />}
            {match.awayTeamApiId != null && <FollowButton targetType="TEAM" targetKey={String(match.awayTeamApiId)} label={match.awayTeam} subject={match.awayTeam} short="" icon={<TeamCrest teamApiId={match.awayTeamApiId} name={match.awayTeam} size={16} />} />}
            {match.leagueApiId != null && match.leagueName && <FollowButton targetType="LEAGUE" targetKey={String(match.leagueApiId)} label={match.leagueName} subject={match.leagueName} short="" icon={<LeagueBadge leagueApiId={match.leagueApiId} leagueName={match.leagueName} showName={false} size={16} />} />}
            {rows[0] && <FollowButton targetType="PREDICTION" targetKey={rows[0].id} label={`${match.homeTeam} vs ${match.awayTeam}`} subject="this match" short="match" icon={<Bell aria-hidden className="h-3.5 w-3.5" />} />}
          </>
        }
      >
        <div className="flex justify-center">
          <EditorialAttribution />
        </div>
      </MatchMasthead>

      <MatchSectionNav sections={sections} />

      {missing.length > 0 && (
        <p className="-mt-4 text-xs text-gray-500">
          Not available for this match: {missing.map((m) => m.split(" (")[0]).join(", ")}. See &ldquo;About this data&rdquo; below.
        </p>
      )}

      {showResult && (
        <MatchResultPanel
          state={state}
          result={result}
          finalScore={finalScore}
          homeTeam={match.homeTeam}
          awayTeam={match.awayTeam}
          homeTeamApiId={match.homeTeamApiId}
          picks={shaped.filter((r) => !("locked" in r && r.locked)).map((r) => ({ id: r.id, market: r.market, pick: r.pick, outcome: r.outcome ?? null }))}
          lockedCount={lockedCount}
          timeZone={timeZone}
        />
      )}

      {topRow && (
        <MatchVerdict
          market={topRow.market}
          pick={topRow.pick}
          confidence={topRow.confidence ?? 0}
          overUnder={topRow.overUnder}
        />
      )}



{shaped.some((r) => !("locked" in r && r.locked)) && (
        <PremiumPanel kicker="Summary" title={`${match.homeTeam} vs ${match.awayTeam} prediction summary`} id="summary">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-gray-400"><tr><th className="p-2">Market</th><th className="p-2">Our pick</th><th className="p-2">Kickoff</th></tr></thead>
              <tbody>
                {shaped.filter((r) => !("locked" in r && r.locked)).map((r) => (
                  <tr key={r.id} className="border-t border-brand-border">
                    <td className="p-2">{r.market}</td>
                    <td className="p-2 font-semibold text-gray-100">{r.pick}</td>
                    <td className="p-2">{match.kickoff.toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })} WAT</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-gray-400">
            More: <Link href="/predictions/today" className="text-brand hover:underline">today&apos;s predictions</Link>
            {h2hLink && <> · <Link href={h2hLink} className="text-brand hover:underline">{match.homeTeam} vs {match.awayTeam} head-to-head</Link></>}
            {" "}· <Link href="/booking-codes" className="text-brand hover:underline">today&apos;s booking codes</Link>
            {" "}· <Link href="/track-record" className="text-brand hover:underline">settled track record</Link>
          </p>
        </PremiumPanel>
      )}

      {preview && (
        <PremiumPanel kicker="Preview" title="Match preview" id="preview">
          <Prose text={preview} />
        </PremiumPanel>
      )}

      {/* After the verdict and preview rather than straight under the
          masthead: the call is what the reader came for, so it sits as close
          to the top as the page allows, and the ad is its own full-width
          block between two panels, never inside a prediction card. */}
      <AdRectangle />

      {topRow && <KeyFactors analysisJson={topRow.analysisJson} />}

      <MatchRecentResults
        home={homeDigest}
        away={awayDigest}
        homeTeam={match.homeTeam}
        awayTeam={match.awayTeam}
        homeHistory={match.homeTeamApiId != null ? histories.get(match.homeTeamApiId) : undefined}
        awayHistory={match.awayTeamApiId != null ? histories.get(match.awayTeamApiId) : undefined}
      />

      <MatchFormGoals
        source={source}
        homeTeam={match.homeTeam}
        awayTeam={match.awayTeam}
        homeTeamApiId={match.homeTeamApiId}
        awayTeamApiId={match.awayTeamApiId}
        leagueName={match.leagueName}
        timeZone={timeZone}
      />

      {/* Who is playing, right under the form: the starting lineups first,
          team news on the switch beside them. Without any team news the
          lineups stand alone. */}
{(hasNews || hasConfirmedLineups({ raw: detail?.lineups, fixtureApiId: fixtureDetail?.fixtureApiId ?? null, homeId: match.homeTeamApiId, awayId: match.awayTeamApiId, kickoff: match.kickoff })) && (
      <PremiumPanel bare kicker="Teams" title={hasNews ? "Lineups & team news" : "Starting lineups"} id="lineups">
        {hasNews ? (
          <LineupsNewsTabs
            lineups={lineupsBody}
            news={<TeamNewsBody homeTeam={match.homeTeam} awayTeam={match.awayTeam} homeDigest={currentHomeDigest} awayDigest={currentAwayDigest} />}
          />
        ) : lineupsBody}
      </PremiumPanel>
      )}

      {/* Between the lineups and the statistics: two reference panels,
          neither of them a call of ours. 320x50 on a phone, 728x90 above. */}
      <AdLeaderboard />

      <MatchStatsComparison
        homeTeam={match.homeTeam}
        awayTeam={match.awayTeam}
        homeDigest={homeDigest}
        awayDigest={awayDigest}
      />

      {/* Mid-content, and deliberately here rather than a section earlier or
          later. The verdict and the key factors are well above, the
          published-markets grid is at the foot, and both of this band's
          neighbours — the stats comparison above, key players below — are
          reference data rather than a call of ours. */}
      <AdRectangle />

      <MatchKeyPlayers
        leagueApiId={match.leagueApiId}
        homeTeam={match.homeTeam}
        awayTeam={match.awayTeam}
        homeTeamApiId={match.homeTeamApiId}
        awayTeamApiId={match.awayTeamApiId}
        homeDigest={homeDigest}
        awayDigest={awayDigest}
      />

      <MatchStandingsContext
        standings={standings}
        homeTeamApiId={match.homeTeamApiId}
        awayTeamApiId={match.awayTeamApiId}
        leagueName={match.leagueName}
        leagueApiId={match.leagueApiId}
        homeTeam={match.homeTeam}
        awayTeam={match.awayTeam}
        season={leagueCache?.season ?? null}
      />

      <MatchH2HSummary
        meetings={evidenceMeetings}
        homeTeam={match.homeTeam}
        awayTeam={match.awayTeam}
        homeTeamApiId={match.homeTeamApiId}
        awayTeamApiId={match.awayTeamApiId}
        h2hLink={h2hLink}
        kickoff={match.kickoff}
        timeZone={timeZone}
      />

      {/* After the head-to-head, before the odds: reference data on both
          sides, and well away from the published-picks grid. */}
      <AdHalfBanner />

      <MatchOddsPanel odds={fixtureDetail?.fixtureApiId != null && oddsCache?.fixtureApiId === fixtureDetail.fixtureApiId ? oddsCache?.oddsJson as unknown as FixtureOdds ?? null : null} fetchedAt={oddsCache?.fetchedAt ?? null} kickoff={match.kickoff} />

      {topRow && <MatchEvidenceGuide marketType={topRow.marketType} selection={topRow.selection} market={topRow.market} pick={topRow.pick} kickoff={match.kickoff} home={homeDigest} away={awayDigest} recordedAt={original && highlightedJob ? highlightedJob.createdAt : null} homeFetchedAt={homeCache?.fetchedAt ?? null} awayFetchedAt={awayCache?.fetchedAt ?? null} />}

      <PublishedMarketComparison rows={shaped.filter(r => !("locked" in r && r.locked))} cache={oddsCache} contexts={comparisonContexts} confirmations={new Map(editorialRows.map(r => [r.id, r.marketConfirmation]))} />

      <MatchTrackRecord leagueApiId={match.leagueApiId} leagueName={match.leagueName} />

      <PremiumPanel
        bare
        kicker="Predictions"
        title={`${rows.length} published ${rows.length === 1 ? "market" : "markets"}`}
        id="markets"
        aside={
          lockedCount > 0 && (
            <span className="font-medium text-gray-500">
              {lockedCount} locked — <Link href="/pricing" className="text-brand hover:underline">upgrade to unlock</Link>
            </span>
          )
        }
      >
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {shaped.map((p) => (
            <PredictionCard key={p.id} p={p as any} hideMatchHeader />
          ))}
        </div>
      </PremiumPanel>

      <MatchPageFooterLinks
        leagueApiId={match.leagueApiId}
        leagueName={match.leagueName}
        currentSlug={params.slug}
        h2hMeetings={h2hMeetings}
        standings={standings}
        homeTeamApiId={match.homeTeamApiId}
        awayTeamApiId={match.awayTeamApiId}
        // From picks an anonymous reader can see: the page is cached and
        // crawled, and a link must not reveal a locked pick's market.
        pathways={marketPathways(rows.filter((r) => canViewCategory(presentedCategory(r.category, r.categories), undefined, undefined, undefined)))}
      />

      {/* Evidence and cache timestamps, then publication time, at the foot:
          reference for anyone checking the page, not something to read before
          the verdict. Editorial publication remains separate from both. */}
      <section aria-labelledby="data-sources" className="space-y-2 border-t border-brand-border pt-6 text-xs leading-relaxed text-gray-500">
        <h2 id="data-sources" className="text-[11px] font-bold uppercase tracking-[0.18em] text-gray-400">About this data</h2>
        <p>
        {original && highlightedJob ? <>Highlighted prediction evidence recorded {highlightedJob.createdAt.toLocaleString("en-GB", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" })} WAT. Recent form, statistics and H2H above use that original evidence.</> : <>Original prediction evidence is unavailable. Recent form, statistics and H2H above describe the latest cached context, which may differ from what was known before kickoff.</>}
        {" "}Team news, player totals, standings and performance records may refresh separately. Published analysis is not automatically rewritten when those figures change.</p>
        {missing.length > 0 && <p>Not shown: {missing.join("; ")}.</p>}
        <p>Team context last fetched: {match.homeTeam}: {stamp(homeCache?.fetchedAt)}; {match.awayTeam}: {stamp(awayCache?.fetchedAt)}. Table cache last fetched: {stamp(leagueCache?.fetchedAt)}. A fetch time does not confirm that every underlying item changed.</p>
        {finalScore && <section aria-labelledby="completed-match-context" className="space-y-2 pt-2"><h2 id="completed-match-context" className="text-sm font-bold text-gray-300">Completed match: published prediction record</h2><p>This match has finished. The published call is retained for review; <Link href="/predictions/today" className="text-brand underline">see today’s predictions</Link>.</p></section>}
      </section>
      {publishedAt && (
        <p className="text-[11px] text-gray-500">
          Published {publishedAt.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}.
          The original prediction is retained; supporting context is labelled separately above.
        </p>
      )}

      {/* Foot of the page, below the footer links. Same reasoning as the
          homepage: the Native Banner only ever goes where the surrounding
          content is chrome. */}
      <PromoBanner placement="match-page" />
      <AdNativeBand />
    </div>
    </WithAdRail>
  );
}
