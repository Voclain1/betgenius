import type { ReactNode } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { ArrowRight, Bookmark, CalendarDays, Lock, Star } from "lucide-react";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { hasActivePaidAccess, type Entitlement } from "@/lib/entitlement";
import { DashboardShell } from "@/components/DashboardShell";
import { dashboardNavItems, loadDashboardContext } from "@/lib/dashboardContext";
import { getPersonalization, interestsOf, personalizePicks, savedHighlights, todaysPicks, upcomingForFavourites, type PersonalizationState } from "@/lib/personalizationData";
import { hasInterests, longDateInZone, marketPreferenceLabel, shouldInviteToPersonalize, shouldStartOnboarding, zoneAbbreviation } from "@/lib/personalization";
import { EmptyState, JumpRow, PickList, PickRow, SavedRow, SectionHeader, UpcomingList } from "@/components/personal/DashboardParts";
import { DASHBOARD_ANCHORS, jumpLinks } from "@/lib/returnShortcuts";
import { DashboardViewTracker, PersonalizeInvite, RemoveSavedButton } from "@/components/personal/ClientBits";
import { leagueSlug, matchSlug, teamSlug } from "@/lib/slug";
import { competitionPredictionsHref } from "@/lib/cupConfig";
import { CategoryPredictionsList } from "@/components/CategoryPredictionsList";
import { SubscriptionBanner } from "@/components/SubscriptionBanner";
import { SignupUpsellModal } from "@/components/SignupUpsellModal";
import { FreeTelegramSheet, PaidTelegramBanner } from "@/components/TelegramPrompt";
import { PaymentConfirmation } from "@/components/PaymentConfirmation";
import { tierFromFlutterwaveReference } from "@/lib/payments/flutterwave";
import { tierFromKorapayReference } from "@/lib/payments/korapay";
import { tierFromBachsReference } from "@/lib/payments/bachs";
import { SignupConfirmation } from "@/components/SignupConfirmation";
import { catStyles } from "@/components/PredictionCard";
import { textTone } from "@/lib/tone";
import { CATEGORY_NAMES, CATEGORY_CHIP_LABELS, getCategoryPredictions } from "@/lib/categoryPredictions";
import { getMonthTrackRecord, MIN_SETTLED_SAMPLE_SIZE } from "@/lib/trackRecord";
import { PREDICTION_CATEGORIES, type PredictionCategory, type SubscriptionStatus, type SubscriptionTier } from "@/lib/enums";
export const dynamic = "force-dynamic";
import { tierFromCheckoutReference } from "@/lib/paystack/checkoutReference";
import { PLAN_PRICING, type PaidTier } from "@/lib/pricing";
import { metalOf, paidMetalsEnabled, METAL_LABEL } from "@/lib/paidMetals";
import { rankPaidSlate } from "@/lib/paidSlate";
import { PAID_TELEGRAM_CHANNEL_NAME, paidTelegramInviteUrl } from "@/lib/paidTelegram";

export const metadata: Metadata = {
  title: "My Account",
  robots: { index: false, follow: false },
};

function categoryKey(cat: PredictionCategory) {
  return cat.toLowerCase();
}

// Short form for the compact tile chips specifically — CATEGORY_NAMES's full
// names ("Today's predictions") wrap inside a two-column mobile tile. Same
// shorthand the main Nav already uses for its links.
const TILE_LABELS = CATEGORY_CHIP_LABELS;

function AccountSection({
  email,
  name,
  memberSince,
  tier,
  status,
  currentPeriodEnd,
  personal,
  savedCount,
}: {
  email: string;
  name: string | null;
  memberSince: Date | null;
  tier: SubscriptionTier;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  personal: PersonalizationState;
  savedCount: number;
}) {
  const rows: Array<{ label: string; value: ReactNode; href?: string; action?: string }> = [
    { label: "Favourite teams", value: personal.teams.length ? personal.teams.map((t) => t.name).join(", ") : "None yet", href: "/dashboard/preferences#teams", action: "Edit" },
    { label: "Favourite competitions", value: personal.leagues.length ? personal.leagues.map((l) => l.name).join(", ") : "None yet", href: "/dashboard/preferences#competitions", action: "Edit" },
    { label: "Preferred markets", value: personal.preferredMarkets.length ? personal.preferredMarkets.map(marketPreferenceLabel).join(", ") : "Any market", href: "/dashboard/preferences#markets", action: "Edit" },
    { label: "Timezone", value: `${personal.timezone} (${zoneAbbreviation(personal.timezone)})`, href: "/dashboard/preferences#timezone", action: "Change" },
    { label: "Saved predictions", value: `${savedCount}`, href: "/dashboard/saved", action: "View" },
    { label: "Notifications", value: "Push alerts, kickoff reminders and quiet hours", href: "/notifications", action: "Manage" },
    { label: "Email", value: "Newsletters and account email", href: "/email", action: "Manage" },
  ];
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">My account</h1>
        <p className="text-sm text-gray-400">
          {name ? `${name} · ` : ""}
          {email}
          {memberSince ? ` · Member since ${memberSince.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: personal.timezone })}` : ""}
        </p>
      </div>
      <SubscriptionBanner tier={tier} status={status} currentPeriodEnd={currentPeriodEnd} />
      <dl className="divide-y divide-brand-border overflow-hidden rounded-xl border border-brand-border bg-brand-card">
        {rows.map((r) => (
          <div key={r.label} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-0.5 px-4 py-3 sm:grid-cols-[12rem_1fr_auto]">
            <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-gray-500">{r.label}</dt>
            <dd className="col-start-1 min-w-0 text-sm text-gray-100 sm:col-start-auto">{r.value}</dd>
            {r.href && (
              <Link href={r.href} className="col-start-2 row-span-2 row-start-1 text-sm font-semibold text-brand hover:underline sm:col-start-auto sm:row-span-1 sm:row-start-auto">
                {r.action}
              </Link>
            )}
          </div>
        ))}
      </dl>
      <Link href="/" className="btn btn-ghost inline-flex">Back to site</Link>
    </div>
  );
}

// Defense in depth: even if a locked category's section key is reached
// directly (a manipulated `?section=` value), this renders instead of the
// real predictions — the row data for that category is never even fetched
// (see the branch below), so there's nothing gated to leak client-side.
function LockedCategorySection({ category }: { category: PredictionCategory }) {
  const name = CATEGORY_NAMES[category];
  const needed = category === "PREMIUM" ? "Premium" : "VIP or Premium";
  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-2xl font-bold">{name}</h1>
      <div className="card flex flex-col items-center gap-3 py-10 text-center">
        <Lock size={28} className="text-gray-500" />
        <p className="text-lg font-semibold">This category is locked</p>
        <p className="max-w-sm text-sm text-gray-400">
          Subscribe to {needed} to unlock {name.toLowerCase()} and full reasoning.
        </p>
        <Link href="/pricing" className="btn btn-primary">Upgrade</Link>
      </div>
    </div>
  );
}

// Embeds a short summary rather than only linking out, from the same
// calendar-month record the public /track-record page shows. Full breakdowns
// (by category and market, recent results) stay on that page.
async function TrackRecordSection() {
  const data = await getMonthTrackRecord();
  const rate = data.headline.decided >= MIN_SETTLED_SAMPLE_SIZE ? data.headline.rate : null;
  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-2xl font-bold">Track record</h1>
      <div className="card space-y-2">
        {rate != null ? (
          <div className="text-lg font-semibold">
            {Math.round(rate * 100)}% win rate <span className="text-sm font-normal text-gray-400">{data.monthLabel}</span>
          </div>
        ) : (
          <p className="text-sm text-gray-400">{data.monthLabel}&apos;s record is still building as matches settle.</p>
        )}
        {data.previousMonth && (
          <div className="text-sm text-gray-400">{data.previousMonth.label} closed at {Math.round(data.previousMonth.rate * 100)}%</div>
        )}
        <Link href="/track-record" className="btn btn-ghost mt-2 inline-flex">View full track record</Link>
      </div>
    </div>
  );
}

function greeting(now: Date, timezone: string): string {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: timezone }).format(now));
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}


// Paid subscribers land on their picks first: Premium sees Premium then VIP
// sections, VIP sees VIP. Today + next 72h, deduped by fixture across tiers
// (Premium label wins). Rows come only from the paid category feeds the
// viewer is entitled to — near-miss review rows are never in those feeds.
async function PaidPicksFirst({ paidTier, currentPeriodEnd, timezone, preview = false }: { paidTier: PaidTier; currentPeriodEnd: Date | null; timezone: string; preview?: boolean }) {
  const now = new Date();
  const horizon = new Date(now.getTime() + 72 * 3_600_000);
  const days = ["today", "tomorrow", "day-2", "day-3"] as const;
  const fetchTier = async (cat: "VIP" | "PREMIUM") => {
    const perDay = await Promise.all(days.map((d) => getCategoryPredictions(cat, d)));
    return perDay.flat().filter((r) => r.kickoff && r.kickoff > now && r.kickoff <= horizon);
  };
  const premiumRows = paidTier === "PREMIUM" ? await fetchTier("PREMIUM") : [];
  // Dedupe by ROW, not fixture: metals allow several qualified markets on
  // one match, and each is a pick the member paid for.
  const seen = new Set(premiumRows.map((r) => r.id));
  const vipRows = (await fetchTier("VIP")).filter((r) => !seen.has(r.id));
  const allRows = [...premiumRows, ...vipRows];
  // Metals: Platinum (Premium only) / Gold / Silver / Bronze sections.
  // Unmetalled legacy rows fall under Silver so nothing vanishes.
  const slate = rankPaidSlate(allRows, (r) => metalOf(r) ?? "SILVER");
  const sections: Array<{label:string;body:string;href:string;rows:typeof allRows}> = paidMetalsEnabled()
    ? slate.sections.map((g) => ({
        label: `${METAL_LABEL[g.metal]} — ${g.title}`,
        body: `${g.body} ${g.stake}.`,
        href: g.metal === "PLATINUM" ? "/predictions/premium" : "/predictions/vip",
        rows: g.rows,
      }))
    : [
        ...(paidTier === "PREMIUM" ? [{ label: "Premium picks", body: "", href: "/predictions/premium", rows: premiumRows }] : []),
        { label: "VIP picks", body: "", href: "/predictions/vip", rows: vipRows },
      ];
  const nav = [
    ...(paidTier === "PREMIUM" ? [{ href: "/predictions/premium", label: "Premium" }] : []),
    { href: "/predictions/vip", label: "VIP" },
    { href: "/predictions/banker", label: "Banker" },
    { href: "/predictions/weekend", label: "Weekend" },
    { href: "/predictions/bet-of-the-day", label: "Bet of the Day" },
    { href: "/track-record", label: "Results & track record" },
  ];
  const expiry = currentPeriodEnd
    ? `Access until ${currentPeriodEnd.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: timezone })}`
    : "Access active";
  const timeFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone });
  const daysLeft = currentPeriodEnd ? Math.max(0, Math.ceil((currentPeriodEnd.getTime() - now.getTime()) / 86_400_000)) : null;
  // Group by calendar date in the viewer's timezone first, metal second.
  // Grouping by metal alone put tomorrow's Bronze under a "Today 0" header,
  // which read as today's card. Dates must be unmistakable.
  const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: timezone });
  const dayLabelFmt = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: timezone });
  const todayKey = dayKeyFmt.format(now);
  const tomorrowKey = dayKeyFmt.format(new Date(now.getTime() + 86_400_000));
  const todayCount = allRows.filter((r) => r.kickoff && dayKeyFmt.format(r.kickoff) === todayKey).length;
  const dateGroups = [...new Set(allRows.filter((r) => r.kickoff).map((r) => dayKeyFmt.format(r.kickoff!)))]
    .sort()
    .map((key) => {
      const dayRows = allRows.filter((r) => r.kickoff && dayKeyFmt.format(r.kickoff) === key);
      const sample = dayRows[0].kickoff!;
      const heading = key === todayKey ? `Today — ${dayLabelFmt.format(sample)}`
        : key === tomorrowKey ? `Tomorrow — ${dayLabelFmt.format(sample)}`
        : dayLabelFmt.format(sample);
      return {
        key,
        heading,
        count: dayRows.length,
        sections: sections
          .map((sec) => ({ ...sec, rows: sec.rows.filter((r) => r.kickoff && dayKeyFmt.format(r.kickoff) === key) }))
          .filter((sec) => sec.rows.length > 0),
      };
    });
  const nextGroup = dateGroups.find((g) => g.key !== todayKey);
  const invite = paidTelegramInviteUrl();
  return (
    <section className="space-y-6" aria-label="Your paid picks">
      {preview && (
        <p className="rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm font-semibold text-amber-200">
          Admin preview — this is exactly what a {paidTier === "PREMIUM" ? "Premium" : "VIP"} subscriber sees. <Link href="/dashboard" className="underline">Exit preview</Link>
        </p>
      )}
      <header className="overflow-hidden rounded-3xl border border-brand-border bg-[#071a10] px-5 py-6 text-white shadow-[0_24px_60px_-32px_rgba(0,200,83,0.55)] sm:px-8 sm:py-8">
        <p className="text-xs font-bold uppercase tracking-[0.18em] text-brand">{paidTier === "PREMIUM" ? "◆ Premium member" : "★ VIP member"}</p>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-black tracking-tight sm:text-4xl">My picks</h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-gray-300">{todayCount > 0 ? "Today's ranked picks first — best quality at the top. No searching, no sales, just your card." : nextGroup ? `No picks today. ${nextGroup.key === tomorrowKey ? "Tomorrow's" : "The next"} card is below, clearly dated.` : "No picks in the next 72 hours yet. New picks appear here as soon as they are published."}</p>
          </div>
          <div className="flex gap-6 text-right">
            <div><div className="text-3xl font-black tabular-nums">{todayCount}</div><div className="text-xs uppercase tracking-wide text-gray-400">Today</div></div>
            <div><div className="text-3xl font-black tabular-nums">{slate.games}</div><div className="text-xs uppercase tracking-wide text-gray-400">Next 72 hours</div></div>
            <div><div className="text-3xl font-black tabular-nums text-brand">{daysLeft ?? "—"}</div><div className="text-xs uppercase tracking-wide text-gray-400">Days left</div></div>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          {invite && <a href={invite} target="_blank" rel="noopener noreferrer" className="btn justify-center bg-[#229ED9] px-4 py-2.5 text-sm font-bold text-white hover:opacity-90">✈ Join {PAID_TELEGRAM_CHANNEL_NAME} on Telegram</a>}
          <span className="text-sm text-gray-400">{expiry} · No auto-renewal</span>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="How to read this page">
        {(paidTier === "PREMIUM" ? ["Platinum — best quality, Premium only", "Gold — core quality", "Silver — more games, bigger prices", "Bronze — bigger risk, stake smaller"] : ["Gold — best quality for VIP", "Silver — more games, bigger prices", "Bronze — bigger risk, stake smaller", "Pick in green under each match"]).map((t) => (
          <div key={t} className="rounded-2xl border border-brand-border bg-brand-card px-4 py-3 text-sm font-semibold leading-6">{t}</div>
        ))}
      </div>
      <p className="text-sm text-gray-400"><strong className="text-gray-100">How to read this page:</strong> start at the top. Platinum and Gold are our best quality picks. Silver gives you more games. Bronze carries bigger risk, so stake smaller.</p>

      {allRows.length === 0 && (
        <EmptyState title="No paid picks in the next 72 hours yet" body="New picks are published through the day as analysis completes. Check back later — this page always has the latest, and picks also post in your private Telegram channel." action={{ href: "/predictions/banker", label: "See Banker card" }} />
      )}
      {todayCount === 0 && nextGroup && (
        <div className="rounded-2xl border border-brand-border bg-brand-card px-4 py-3" role="status">
          <p className="text-sm font-bold">No picks today</p>
          <p className="mt-1 text-sm text-gray-400">{nextGroup.key === tomorrowKey ? "Tomorrow's card is below" : `The next card (${nextGroup.heading}) is below`} — every section is dated, so nothing here is being passed off as today&apos;s picks. New picks for today appear here as soon as they are published.</p>
        </div>
      )}
      {dateGroups.map((group) => (
        <div key={group.key} className="space-y-4">
          <SectionHeader title={group.heading} count={group.count} />
          {group.sections.map((section) => (
        <div key={`${group.key}-${section.label}`} className="space-y-3">
          <SectionHeader title={section.label} count={section.rows.length} action={{ href: section.href, label: "All picks" }} />
          {section.body ? <p className="text-sm text-gray-400">{section.body}</p> : null}
          <div className="overflow-hidden rounded-2xl border border-brand-border bg-brand-card">
            {section.rows.map((r) => {
              const home = r.homeTeam ?? r.fixture?.homeTeam?.name ?? "";
              const away = r.awayTeam ?? r.fixture?.awayTeam?.name ?? "";
              const slug = r.kickoff ? matchSlug({ homeTeam: home, awayTeam: away, kickoff: r.kickoff }) : null;
              const late = r.kickoff && r.publishedAt && r.kickoff.getTime() - r.publishedAt.getTime() < 12 * 3_600_000;
              return (
                <details key={r.id} className="group border-b border-brand-border last:border-b-0">
                  <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 transition hover:bg-brand-bg/50 [&::-webkit-details-marker]:hidden" aria-label={`Show details for ${home} vs ${away}`}>
                    <span className="hidden w-28 shrink-0 text-xs tabular-nums text-gray-500 sm:block">{r.kickoff ? timeFmt.format(r.kickoff) : ""}</span>
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      {r.fixture?.homeTeam?.logo && <img src={r.fixture.homeTeam.logo} alt="" className="h-6 w-6 shrink-0 object-contain" loading="lazy" />}
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-bold leading-snug">{home} <span className="font-normal text-gray-500">vs</span> {away}</span>
                        <span className="block text-xs tabular-nums text-gray-500 sm:hidden">{r.kickoff ? timeFmt.format(r.kickoff) : ""}</span>
                      </span>
                      {r.fixture?.awayTeam?.logo && <img src={r.fixture.awayTeam.logo} alt="" className="hidden h-6 w-6 shrink-0 object-contain sm:block" loading="lazy" />}
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-sm font-black leading-snug text-brand sm:text-base">{r.pick}{r.odds != null && <span className="ml-2 text-sm font-bold text-gray-100">@ {r.odds.toFixed(2)}</span>}</span>
                      {late && <span className="block text-xs text-amber-300">Added late</span>}
                    </span>
                    <span className="shrink-0 text-xs font-semibold text-gray-400 group-open:hidden">Details</span>
                    <span className="hidden shrink-0 text-xs font-semibold text-gray-400 group-open:inline">Close</span>
                  </summary>
                  <div className="border-t border-brand-border bg-brand-bg/40 px-4 py-3">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs uppercase tracking-wide text-gray-500">
                      <span>{r.leagueName ?? ""}</span><span>{r.market}</span>{r.kickoff && <span className="tabular-nums">{timeFmt.format(r.kickoff)}</span>}
                    </div>
                    {r.reasoning && <p className="mt-2 max-w-3xl text-sm leading-6 text-gray-300">{r.reasoning}</p>}
                    {slug && <Link href={`/predictions/match/${slug}`} className="mt-3 inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">Full analysis <ArrowRight size={14} /></Link>}
                  </div>
                </details>
              );
            })}
          </div>
        </div>
          ))}
        </div>
      ))}

      <nav className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Paid shortcuts">
        {nav.map((n) => (
          <Link key={n.href} href={n.href} className="group flex items-center justify-between gap-2 rounded-2xl border border-brand-border bg-brand-card p-3 text-sm font-semibold transition hover:border-brand/50">
            {n.label}<ArrowRight size={14} className="shrink-0 text-gray-500 transition group-hover:translate-x-0.5 group-hover:text-brand" />
          </Link>
        ))}
      </nav>
    </section>
  );
}

// The personalised overview. Every section reads real published data and
// says plainly when there is nothing to show; nothing is invented to fill it.
// Below it, the existing subscription banner and category tiles carry on.
async function OverviewSection({
  userId,
  name,
  viewer,
  personal,
  tier,
  status,
  currentPeriodEnd,
  unlockedCategories,
  paymentNotice,
  telegramBanner,
  paidTier,
  previewTier = null,
  isAdmin = false,
}: {
  userId: string;
  name: string | null;
  viewer: Entitlement;
  personal: PersonalizationState;
  tier: SubscriptionTier;
  status: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  unlockedCategories: PredictionCategory[];
  paymentNotice?: ReactNode;
  /** Persistent paid-channel banner; server-built only for active paid access with a configured invite. */
  telegramBanner?: ReactNode;
  paidTier: PaidTier | null;
  previewTier?: PaidTier | null;
  isAdmin?: boolean;
}) {
  const now = new Date();
  const tz = personal.timezone;
  const interests = interestsOf(personal);
  const personalised = hasInterests(interests);
  const favouriteCount = personal.teams.length + personal.leagues.length;

  const [picks, upcoming, saved, categoryCounts] = await Promise.all([
    todaysPicks(viewer, tz, now),
    upcomingForFavourites(personal, now),
    savedHighlights(userId, viewer, now),
    Promise.all(unlockedCategories.map(async (cat) => [cat, (await getCategoryPredictions(cat)).length] as const)),
  ]);
  const { relevant, others } = personalizePicks(picks, interests, now);
  const invite = shouldInviteToPersonalize({
    hasPreferenceRow: personal.hasPreferenceRow,
    favouriteCount,
    marketCount: personal.preferredMarkets.length,
    skipped: !!personal.onboardingSkippedAt,
    completed: !!personal.onboardingCompletedAt,
  });
  const firstName = name?.trim().split(/\s+/)[0];
  const today = longDateInZone(now, tz);
  const fixturesToday = upcoming
    .filter((fixture) => longDateInZone(fixture.kickoff, tz) === today)
    .sort((a, b) => Number(b.followedTeam) - Number(a.followedTeam));
  const fixturesToShow = fixturesToday.length ? fixturesToday.slice(0, 6) : upcoming.slice(0, 1);

  const effectivePaidTier = previewTier ?? paidTier;
  if (effectivePaidTier) {
    return (
      <div className="space-y-8">
        <DashboardViewTracker personalized={personalised} />
        {paymentNotice}
        {telegramBanner}
        <PaidPicksFirst paidTier={effectivePaidTier} currentPeriodEnd={previewTier ? new Date(now.getTime() + 23 * 86_400_000) : currentPeriodEnd} timezone={tz} preview={!!previewTier} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Link href="/dashboard/saved" className="rounded-2xl border border-brand-border bg-brand-card p-4 font-semibold">Saved predictions <span className="block text-sm font-normal text-gray-400">{saved.total} saved</span></Link>
          <Link href="/track-record" className="rounded-2xl border border-brand-border bg-brand-card p-4 font-semibold">Results &amp; track record <span className="block text-sm font-normal text-gray-400">Settled in public</span></Link>
          <Link href="/dashboard?section=account" className="rounded-2xl border border-brand-border bg-brand-card p-4 font-semibold">Account <span className="block text-sm font-normal text-gray-400">Plan, preferences, notifications</span></Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <DashboardViewTracker personalized={personalised} />
      {paymentNotice}

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-gray-500">
            {today} · {zoneAbbreviation(tz, now)}
          </p>
          <h1 className="mt-1 text-2xl font-black tracking-tight sm:text-[1.75rem]">
            {greeting(now, tz)}{firstName ? `, ${firstName}` : ""}
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/predictions/today" className="btn btn-ghost px-3 py-1.5 text-sm">Today&apos;s tips</Link>
          <Link href="/dashboard/preferences" className="btn btn-ghost px-3 py-1.5 text-sm">Edit preferences</Link>
          {isAdmin && <Link href="/dashboard?preview=paid-vip" className="btn btn-ghost px-3 py-1.5 text-sm">Preview as VIP</Link>}
          {isAdmin && <Link href="/dashboard?preview=paid-premium" className="btn btn-ghost px-3 py-1.5 text-sm">Preview as Premium</Link>}
        </div>
      </header>

      <JumpRow links={jumpLinks({ savedTotal: saved.total, upcomingCount: fixturesToShow.length, favouriteCount })} />

      {(
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-border bg-brand-card px-4 py-4" aria-label="Upgrade">
          <div>
            <p className="font-semibold">VIP and Premium picks are locked</p>
            <p className="text-sm text-gray-400">Members see their paid picks first here, every day. No auto-renewal.</p>
          </div>
          <Link href="/pricing" className="btn btn-primary">See plans</Link>
        </section>
      )}

      {invite && <PersonalizeInvite />}

      <section id={DASHBOARD_ANCHORS.upcoming} className="scroll-mt-16 space-y-3" aria-label="Fixtures for you">
        <SectionHeader
          title={fixturesToday.length ? "Your matches today" : fixturesToShow.length ? "Your next match" : "Upcoming for you"}
          action={{ href: "/dashboard/preferences#teams", label: favouriteCount ? "Manage teams and competitions" : "Choose teams" }}
        />
        {fixturesToShow.length > 0 ? (
          <UpcomingList fixtures={fixturesToShow} timezone={tz} />
        ) : favouriteCount ? (
          <EmptyState icon={<CalendarDays size={18} />} title="No upcoming fixtures found" body="There are no scheduled matches for your teams or competitions in the available fixture list." />
        ) : (
          <EmptyState icon={<Star size={18} />} title="Follow your teams" body="See their next matches here, even before a prediction is published." />
        )}
      </section>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="space-y-3" aria-labelledby="for-you">
          <span id="for-you" className="sr-only">Today&apos;s predictions for you</span>
          {personalised ? (
            <>
              <SectionHeader title="For you today" count={relevant.length} action={{ href: "/predictions/today", label: "All of today" }} />
              {relevant.length > 0 ? (
                <PickList>{relevant.slice(0, 8).map((r) => <PickRow key={r.row.id} row={r.row} reasons={r.reasons} timezone={tz} />)}</PickList>
              ) : (
                <EmptyState
                  title={picks.length ? "Nothing from your teams or markets today" : "No predictions published for today yet"}
                  body={picks.length
                    ? "None of today's published predictions involve your teams, competitions or preferred markets. The rest of today's slate is below."
                    : "Predictions are published through the day as the analysis for each fixture completes. Check back later."}
                  action={{ href: "/dashboard/preferences", label: "Review your preferences" }}
                />
              )}
              {others.length > 0 && (
                <div className="space-y-3 pt-2">
                  <SectionHeader title="Also today" />
                  <PickList>{others.slice(0, relevant.length ? 4 : 8).map((r) => <PickRow key={r.row.id} row={r.row} reasons={[]} timezone={tz} />)}</PickList>
                </div>
              )}
            </>
          ) : (
            <>
              <SectionHeader title="Today's top predictions" count={others.length} action={{ href: "/predictions/today", label: "All of today" }} />
              {others.length > 0 ? (
                <PickList>{others.slice(0, 8).map((r) => <PickRow key={r.row.id} row={r.row} reasons={[]} timezone={tz} />)}</PickList>
              ) : (
                <EmptyState title="No predictions published for today yet" body="Predictions are published through the day as the analysis for each fixture completes." action={{ href: "/predictions", label: "Browse predictions" }} />
              )}
            </>
          )}
        </section>

        <div className="space-y-8">
          <section id={DASHBOARD_ANCHORS.saved} className="scroll-mt-16 space-y-3">
            <SectionHeader title="Saved" count={saved.total || undefined} action={saved.total ? { href: "/dashboard/saved", label: "View all" } : undefined} />
            {saved.total === 0 ? (
              <EmptyState icon={<Bookmark size={18} />} title="No saved predictions" body="Tap the bookmark on any prediction to keep it here and follow its result." action={{ href: "/predictions/today", label: "Browse today's predictions" }} />
            ) : (
              <div className="space-y-4">
                {saved.upcoming.length > 0 && (
                  <PickList>{saved.upcoming.map((i) => <SavedRow key={i.id} item={i} timezone={tz} actions={<RemoveSavedButton predictionId={i.predictionId} savedId={i.id} />} />)}</PickList>
                )}
                {saved.settled.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold text-gray-500">Latest results</div>
                    <PickList>{saved.settled.map((i) => <SavedRow key={i.id} item={i} timezone={tz} />)}</PickList>
                  </div>
                )}
                {saved.upcoming.length === 0 && saved.settled.length === 0 && (
                  <p className="text-sm text-gray-400">Your saved predictions are waiting on results. <Link href="/dashboard/saved" className="font-semibold text-brand hover:underline">Open saved</Link></p>
                )}
              </div>
            )}
          </section>

          <section id={DASHBOARD_ANCHORS.favourites} className="scroll-mt-16 space-y-3">
            <SectionHeader title="Teams and competitions you follow" action={{ href: favouriteCount ? "/following" : "/dashboard/preferences#teams", label: favouriteCount ? "View Following" : "Choose teams" }} />
            {favouriteCount ? (
              <div className="flex flex-wrap gap-2">
                {personal.teams.map((t) => (
                  <Link key={`t${t.id}`} href={`/predictions/team/${teamSlug(t.name)}`} className="inline-flex min-h-9 items-center rounded-lg border border-brand-border px-3 text-sm text-gray-100 hover:border-gray-500">{t.name}</Link>
                ))}
                {personal.leagues.map((l) => (
                  <Link key={`l${l.id}`} href={competitionPredictionsHref(l.id, leagueSlug(l.name, l.id))} className="inline-flex min-h-9 items-center rounded-lg border border-brand-border px-3 text-sm text-gray-400 hover:border-gray-500">{l.name}</Link>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-400">No favourites yet. Teams and competitions you follow appear here.</p>
            )}
          </section>
        </div>
      </div>

      <SubscriptionBanner tier={tier} status={status} currentPeriodEnd={currentPeriodEnd} />

      <div className="space-y-3">
        <SectionHeader title="Your categories" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {categoryCounts.map(([cat, count]) => (
            <Link
              key={cat}
              href={`/dashboard?section=${categoryKey(cat)}`}
              className="group flex flex-col gap-2 rounded-xl border border-brand-border bg-brand-card p-3 transition hover:bg-brand-bg/60"
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`whitespace-nowrap text-[11px] font-bold uppercase tracking-[0.1em] ${textTone(catStyles[cat] ?? "text-gray-400")}`}>{TILE_LABELS[cat]}</span>
                <ArrowRight size={14} className="shrink-0 text-gray-500 transition group-hover:translate-x-0.5 group-hover:text-brand" />
              </div>
              <div className="text-xl font-bold tabular-nums">{count} <span className="text-xs font-normal text-gray-400">live</span></div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}

export default async function AccountDashboard({
  searchParams,
}: {
  searchParams: { section?: string; preview?: string; paid?: string; reference?: string; trxref?: string; provider?: string; tx_ref?: string; transaction_id?: string };
}) {
  const { session, userId, sub, account, viewer, canViewMap } = await loadDashboardContext("/dashboard");
  const unlockedCategories = PREDICTION_CATEGORIES.filter((cat) => canViewMap[cat]);
  const personal = await getPersonalization(userId);

  // A brand-new account lands in the setup flow once. Only the bare
  // /dashboard: a payment callback (?paid=1, references) or any ?section= is
  // a destination the reader asked for and is never intercepted. Existing
  // accounts are never redirected — they get the invitation card instead.
  const bare = !searchParams.section && !searchParams.paid && !searchParams.reference && !searchParams.trxref && !searchParams.tx_ref;
  if (
    bare &&
    account &&
    shouldStartOnboarding({ createdAt: account.createdAt, hasPreferenceRow: personal.hasPreferenceRow, favouriteCount: personal.teams.length + personal.leagues.length })
  ) {
    redirect("/dashboard/welcome");
  }

  // Paystack appends reference/trxref to the callback; Flutterwave appends
  // tx_ref and transaction_id (lib/payments/flutterwave); Korapay returns to
  // the reference we put in its redirect_url (lib/payments/korapay).
  const paymentReference = searchParams.reference ?? searchParams.trxref ?? searchParams.tx_ref ?? null;
  const paymentTier = tierFromCheckoutReference(paymentReference) ?? tierFromFlutterwaveReference(paymentReference) ?? tierFromKorapayReference(paymentReference) ?? tierFromBachsReference(paymentReference) ??
    (sub?.tier === "VIP" || sub?.tier === "PREMIUM" ? sub.tier as PaidTier : null);
  // Whether THIS payment landed — not whether the viewer has access. The two
  // used to be the same test, so a subscriber who already had access and
  // abandoned a renewal or upgrade came back to "Payment received", and the
  // purchase event fired for money that never moved. With a reference, the
  // answer is whether that reference bought a period for this user.
  const paymentApplied =
    searchParams.paid !== "1"
      ? false
      : paymentReference
        ? sub?.lastPaymentRef === paymentReference ||
          !!(await prisma.paymentAttempt.findFirst({
            where: { reference: paymentReference, userId: userId, entitlementGrantedAt: { not: null } },
            select: { id: true },
          }))
        : hasActivePaidAccess(sub);

  const navItems = dashboardNavItems(canViewMap);
  const paidTier = hasActivePaidAccess(sub) && (sub?.tier === "VIP" || sub?.tier === "PREMIUM") ? (sub.tier as PaidTier) : null;
  // The paid invite reaches the banner only behind active paid access —
  // the same gate as the payment confirmation and the picks header. It is
  // the existing shared, approval-gated invite (lib/paidTelegram.ts);
  // there is no per-member invite to hand out instead.
  const paidInvite = paidTier ? paidTelegramInviteUrl() : null;

  // Only the sections this page renders; saved/preferences/notifications are their own routes.
  const validKeys = new Set(["overview", "track-record", "account", ...PREDICTION_CATEGORIES.map(categoryKey)]);
  const requested = searchParams.section?.toLowerCase();
  const activeKey = requested && validKeys.has(requested) ? requested : "overview";

  let content: ReactNode;
  let title: string;
  const activeCategory = PREDICTION_CATEGORIES.find((cat) => categoryKey(cat) === activeKey);

  if (activeKey === "overview") {
    title = "My dashboard";
    content = (
      <OverviewSection
        userId={userId}
        name={account?.name ?? session.user.name ?? null}
        viewer={viewer}
        personal={personal}
        tier={viewer.tier ?? "FREE"}
        status={viewer.status ?? "PENDING"}
        currentPeriodEnd={sub?.currentPeriodEnd ?? null}
        unlockedCategories={unlockedCategories}
        paidTier={paidTier}
        telegramBanner={paidTier && paidInvite ? <PaidTelegramBanner userId={userId} tier={paidTier} inviteUrl={paidInvite} /> : null}
        isAdmin={session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN"}
        previewTier={(session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN") && searchParams.preview === "paid-premium" ? "PREMIUM" : (session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN") && searchParams.preview === "paid-vip" ? "VIP" : null}
        paymentNotice={
          // `paid=1` only decides whether to SHOW this; whether the payment
          // landed is `activated`, computed from the database row above. The
          // reference is what Paystack appends to the callback URL, and it is
          // passed through only so the component can ASK the server to verify
          // it — a reference in the URL grants nothing by itself.
          searchParams.paid === "1" ? (
            <PaymentConfirmation
              userId={userId}
              activated={paymentApplied}
              reference={paymentReference}
              provider={searchParams.provider ?? null}
              transactionId={searchParams.transaction_id ?? null}
              tier={paymentTier}
              value={paymentTier ? PLAN_PRICING[paymentTier].ngn : null}
              paidTelegramInviteUrl={paymentApplied && hasActivePaidAccess(sub) ? paidTelegramInviteUrl() : null}
            />
          ) : null
        }
      />
    );
  } else if (activeCategory) {
    title = CATEGORY_NAMES[activeCategory];
    const canView = canViewMap[activeCategory];
    if (!canView) {
      content = <LockedCategorySection category={activeCategory} />;
    } else {
      const rows = await getCategoryPredictions(activeCategory);
      const shaped = rows.map((r) => ({ ...r, category: activeCategory }));
      content = (
        <div className="space-y-4">
          <div className="flex items-end justify-between">
            <div>
              <h1 className="text-2xl font-bold">{CATEGORY_NAMES[activeCategory]}</h1>
              <p className="text-sm text-gray-400">{shaped.length} live picks</p>
            </div>
            <Link href={`/predictions/${activeKey}`} className="btn btn-ghost text-sm">
              View full page
            </Link>
          </div>
          <CategoryPredictionsList category={activeCategory} rows={shaped as any} />
        </div>
      );
    }
  } else if (activeKey === "track-record") {
    title = "Track Record";
    content = <TrackRecordSection />;
  } else {
    title = "Account";
    content = (
      <AccountSection
        email={session.user.email}
        name={account?.name ?? null}
        memberSince={account?.createdAt ?? null}
        personal={personal}
        savedCount={await prisma.savedPrediction.count({ where: { userId } })}
        tier={viewer.tier ?? "FREE"}
        status={viewer.status ?? "PENDING"}
        currentPeriodEnd={sub?.currentPeriodEnd ?? null}
      />
    );
  }

  return (
    <DashboardShell items={navItems} activeKey={activeKey} title={title} userEmail={session.user.email}>
      <SignupConfirmation method={(session as any).pendingSignUpMethod ?? null} />
      {content}
      {/* The post-signup plan offer. Mounted HERE because /dashboard is where
          both signup paths already land — credentials registration pushes to
          it, and Google OAuth returns to it — so nothing needed redirecting to
          make this appear at the right moment.

          Every input is server-derived. `paid` comes from the same resolved
          entitlement the rest of this page gates on, not from a session claim,
          so a customer who paid seconds after registering is never sold a plan
          they already hold. The component decides only whether it was already
          dismissed. */}
      {/* Free Telegram half-sheet: once after signup / first dashboard,
          then at most one reminder seven days later. Server-gated to
          unpaid accounts; the component defers while the plan modal
          below is still unanswered so the two never stack. */}
      {account && !hasActivePaidAccess(sub) && (
        <FreeTelegramSheet userId={userId} createdAt={account.createdAt.toISOString()} paid={false} />
      )}
      {account && (
        <SignupUpsellModal
          userId={userId}
          createdAt={account.createdAt.toISOString()}
          tier={viewer.tier ?? "FREE"}
          paid={hasActivePaidAccess(sub)}
        />
      )}
    </DashboardShell>
  );
}
