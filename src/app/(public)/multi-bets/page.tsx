import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canViewCategory } from "@/lib/access";
import { getViewerEntitlement } from "@/lib/viewerEntitlement";
import { CATEGORY_NAMES } from "@/lib/categoryPredictions";
import type { PredictionCategory } from "@/lib/enums";
import { ComboCard, type ComboView } from "@/components/ComboCard";
import { comboIsUpcoming } from "@/lib/combos";
import { AffiliateDisclosure } from "@/components/AffiliateDisclosure";
import Link from "next/link";
import { CategoryMasthead } from "@/components/CategoryMasthead";
import { PremiumPanel } from "@/components/PremiumPanel";
import { BookingCodes } from "@/components/BookingCodes";
import { audiencesForTier } from "@/lib/bookingCodes";
import { isAdmin } from "@/lib/access";
import { JsonLd, breadcrumbJsonLd } from "@/lib/seo";

// Stable search destination: absence of today's combinations is not a reason
// to invent picks or strip the canonical from an educational multi-bet hub.
export const metadata: Metadata = {
  title: "Football Multi Bet Predictions & Accumulators",
  description: "Browse published football multi-bet predictions, inspect individual selections and available odds, and learn how accumulator risk and settlement work.",
  alternates: { canonical: "/multi-bets" },
};

export default async function MultiBetsPage() {
  const session = await getServerSession(authOptions);
  const viewer = await getViewerEntitlement();

  const allCombos = await prisma.combo.findMany({
    where: { published: true },
    orderBy: { createdAt: "desc" },
    select: { id: true, title: true, description: true, category: true, oddsTier: true, legs: { select: { predictionId: true } } },
  });
  const predictionIds = [...new Set(allCombos.flatMap((combo) => combo.legs.map((leg) => leg.predictionId).filter((id): id is string => !!id)))];
  const predictionKickoffs = predictionIds.length
    ? await prisma.prediction.findMany({ where: { id: { in: predictionIds } }, select: { id: true, kickoff: true } })
    : [];
  const kickoffByPrediction = new Map(predictionKickoffs.map((prediction) => [prediction.id, prediction.kickoff]));
  const combos = allCombos.filter((combo) => comboIsUpcoming(combo.legs.map((leg) => leg.predictionId ? kickoffByPrediction.get(leg.predictionId) ?? null : null)));

  const unlocked = combos.filter((c) =>
    canViewCategory(c.category as PredictionCategory, viewer.tier, viewer.status, viewer.role),
  );
  const unlockedIds = new Set(unlocked.map((c) => c.id));

  // Locked combos never get their leg data fetched — same defense-in-depth
  // standard as Bet Builder and the dashboard: nothing gated reaches the
  // client for a category the viewer can't see.
  const legs = unlocked.length
    ? await prisma.comboLeg.findMany({
        where: { comboId: { in: [...unlockedIds] } },
        orderBy: { order: "asc" },
        select: { id: true, comboId: true, matchLabel: true, market: true, pick: true, odds: true },
      })
    : [];
  const legsByCombo = new Map<string, typeof legs>();
  for (const leg of legs) {
    const arr = legsByCombo.get(leg.comboId) ?? [];
    arr.push(leg);
    legsByCombo.set(leg.comboId, arr);
  }

  const bookingCodes = await prisma.bookingCode.findMany({
    where: { active: true, expiresAt: { gt: new Date() }, audience: { in: audiencesForTier(viewer.status === "ACTIVE" ? viewer.tier : null, isAdmin(viewer.role)) } },
    orderBy: [{ audience: "asc" }, { bookmaker: "asc" }],
    select: { id: true, bookmaker: true, code: true, label: true, audience: true, totalOdds: true },
  }).catch(() => []);

  const bookmakers = await prisma.bookmaker.findMany({
    where: { active: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, affiliateUrl: true, logoUrl: true },
  });

  // Grouped by tier ASCENDING, then the hand-built combos last.
  //
  // Ascending because the ladder is meant to be climbed: the 3x is the one a
  // reader is most likely to actually place, and leading with the 50x would
  // put the longest shot on the page at the top and read as a lottery ticket
  // rather than as the end of a range.
  //
  // The manual Multi Bets keep their place on this page rather than moving
  // elsewhere — they are the same kind of thing, they simply have no tier and
  // no prices, which is exactly what oddsTier being null says.
  const tiered = combos.filter((c) => c.oddsTier != null).sort((a, b) => a.oddsTier! - b.oddsTier!);
  const manual = combos.filter((c) => c.oddsTier == null);
  // A tier holds ONE card on a normal day (the pass is idempotent per tier per
  // day), so the three-column grid the manual combos use would leave two thirds
  // of every tier row empty. These sections get a single column in a narrower
  // container instead: the card fills its width rather than being a third of a
  // row with nothing beside it, and a tier that happens to carry two cards —
  // yesterday's ladder can still be upcoming alongside today's — stacks them
  // rather than reflowing into a half-empty row.
  //
  // `layout` rather than a conditional on `key`: the manual section keeps the
  // grid it has always had, and the difference between the two is stated as
  // data rather than inferred from a string comparison at render time.
  const sections: {
    key: string;
    heading: string;
    blurb: string;
    layout: "stack" | "grid";
    combos: typeof combos;
  }[] = [
    ...[...new Set(tiered.map((c) => c.oddsTier!))].map((tier) => ({
      key: `tier-${tier}`,
      heading: `${tier}x`,
      blurb: `Targeting a combined ${tier}x return. Every leg is a published tip priced at a real, multi-bookmaker quote.`,
      layout: "stack" as const,
      combos: tiered.filter((c) => c.oddsTier === tier),
    })),
    ...(manual.length
      ? [
          {
            key: "manual",
            heading: "Editor's multi bets",
            blurb: "Hand-built accumulators from our published tips.",
            layout: "grid" as const,
            combos: manual,
          },
        ]
      : []),
  ].filter((s) => s.combos.length > 0);

  const tierCount = new Set(tiered.map((c) => c.oddsTier)).size;

  return (
    <div className="space-y-10">
      <JsonLd data={breadcrumbJsonLd([{ name: "Home", path: "/" }, { name: "Multi bet predictions", path: "/multi-bets" }])} />
      <CategoryMasthead
        kicker="Accumulators"
        title="Multi bet predictions"
        blurb="Multi bets, also called accumulators or multiples, combine selections from several football fixtures. Browse combinations built from published BetGenius predictions, compare their combined odds and review the individual markets. Some selections require a subscription; locked cards show the membership needed."
        stats={
          combos.length > 0
            ? [
                { label: combos.length === 1 ? "Multi bet" : "Multi bets", value: String(combos.length), accent: true },
                ...(tierCount > 0 ? [{ label: tierCount === 1 ? "Odds tier" : "Odds tiers", value: String(tierCount) }] : []),
                ...(manual.length > 0 ? [{ label: "Editor's picks", value: String(manual.length) }] : []),
              ]
            : []
        }
      />

      {bookingCodes.length > 0 && <BookingCodes codes={bookingCodes} />}
      {bookmakers.length > 0 && <AffiliateDisclosure compact />}

      {combos.length === 0 ? (
        <p className="rounded-3xl border border-brand-border bg-brand-card p-6 text-sm text-gray-400">No multi bets published yet — check back soon.</p>
      ) : (
        sections.map((section) => (
          <PremiumPanel
            key={section.key}
            kicker={section.layout === "stack" ? "Target return" : "Hand-built"}
            title={section.heading}
            id={`multi-${section.key}`}
            bare
          >
            <p className="-mt-2 mb-4 max-w-2xl text-sm text-gray-400">{section.blurb}</p>
            <div
              className={
                section.layout === "stack"
                  ? "grid max-w-2xl grid-cols-1 gap-4"
                  : "grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3"
              }
            >
              {section.combos.map((c) => (
                <ComboCard
                  key={c.id}
                  combo={{
                    id: c.id,
                    title: c.title,
                    description: c.description,
                    category: c.category,
                    oddsTier: c.oddsTier,
                    legs: (legsByCombo.get(c.id) ?? []).map(({ comboId, ...leg }) => leg),
                  }}
                  locked={!unlockedIds.has(c.id)}
                  categoryLabel={CATEGORY_NAMES[c.category as PredictionCategory]}
                  bookmakers={bookmakers}
                />
              ))}
            </div>
          </PremiumPanel>
        ))
      )}

      <PremiumPanel kicker="Before you bet" title="How to assess a multi bet" id="assess-multi">
        <div className="space-y-3">
          <p className="text-sm leading-7 text-gray-300">An accumulator normally requires every included leg to win. A void or cancelled leg may change the settled odds under the bookmaker&apos;s rules. Adding selections increases the conditions the ticket must meet; a higher displayed odds target is not stronger evidence.</p>
          <p className="text-sm leading-7 text-gray-300">Decimal odds multiply: three selections priced at 1.50, 1.60 and 1.80 combine to 4.32. That figure describes the potential gross return as a multiple of the stake, not the profit or a guarantee. An odds-tier label is a target; inspect the actual combined quote and confirm the available price with your bookmaker.</p>
          <p className="text-sm leading-7 text-gray-300">Open the underlying match predictions, compare their reasoning and check that team news or kickoff status has not changed. Our <Link href="/methodology" className="font-semibold text-brand hover:underline">prediction methodology</Link> explains confidence and evidence limits, while the <Link href="/track-record" className="font-semibold text-brand hover:underline">track record</Link> retains settled results.</p>
          <p className="text-xs leading-5 text-gray-500">Odds may move or become unavailable. BetGenius does not guarantee a return, and no accumulator should be treated as certain.</p>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <Link href="/guides/how-accumulators-work" className="font-semibold text-brand hover:underline">How accumulators work</Link>
            <Link href="/guides/how-to-check-a-multi-bet-coupon" className="font-semibold text-brand hover:underline">Multi-bet coupon checklist</Link>
            <Link href="/odds-calculator" className="font-semibold text-brand hover:underline">Understand odds and implied probability</Link>
            <Link href="/predictions/today" className="font-semibold text-brand hover:underline">Browse individual football predictions</Link>
          </div>
        </div>
      </PremiumPanel>
    </div>
  );
}
