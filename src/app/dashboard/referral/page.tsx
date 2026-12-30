import type { Metadata } from "next";
import { cookies } from "next/headers";
import { DashboardShell } from "@/components/DashboardShell";
import { ReferralShare } from "@/components/ReferralShare";
import { dashboardNavItems, loadDashboardContext } from "@/lib/dashboardContext";
import { prisma } from "@/lib/prisma";
import {
  lagosYearStart,
  maskEmail,
  REFERRAL_COOKIE,
  REFERRER_YEARLY_WEEK_CAP,
} from "@/lib/referral";
import { claimReferral, ensureReferralCode } from "@/lib/referralService";

export const metadata: Metadata = { title: "Invite a friend", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Joined — not paid yet",
  QUALIFIED: "Paid — rewards landing soon",
  REWARDED: "Rewarded",
  REJECTED: "Did not qualify",
  CLAWED_BACK: "Payment refunded — days removed",
};

function formatDay(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" });
}

export default async function ReferralPage() {
  const { session, userId, sub, viewer, canViewMap } = await loadDashboardContext("/dashboard/referral");

  // Fallback claim: registration, Google button and One Tap claim at
  // sign-up, but a friend who lands here first with the invite cookie
  // still set is attributed now. Idempotent (one attribution per account)
  // and refused for old accounts / prior payers by claimReferral itself.
  try {
    const code = cookies().get(REFERRAL_COOKIE)?.value ?? null;
    if (code) await claimReferral({ referredUserId: userId, code });
  } catch (error) {
    console.error("[referral] dashboard fallback claim failed", error);
  }

  const code = await ensureReferralCode(userId);
  const link = `https://betgenius.ng/r/${code}`;
  const yearStart = lagosYearStart(new Date());

  const [joined, qualifying, rewardedThisYear, recent] = await Promise.all([
    prisma.referralAttribution.count({ where: { referrerId: userId, kind: "MEMBER" } }),
    prisma.referralAttribution.count({
      where: { referrerId: userId, kind: "MEMBER", status: { in: ["QUALIFIED", "REWARDED"] } },
    }),
    prisma.referralAttribution.findMany({
      where: { referrerId: userId, kind: "MEMBER", status: "REWARDED", rewardedAt: { gte: yearStart } },
      select: { referrerRewardDays: true },
    }),
    prisma.referralAttribution.findMany({
      where: { referrerId: userId, kind: "MEMBER" },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: {
        id: true,
        status: true,
        createdAt: true,
        referrerRewardDays: true,
        referred: { select: { email: true } },
      },
    }),
  ]);
  const weeksUsed = rewardedThisYear.filter((row) => row.referrerRewardDays > 0).length;
  const freeDaysEarned = rewardedThisYear.reduce((sum, row) => sum + row.referrerRewardDays, 0);
  const paidUntil =
    viewer.status === "ACTIVE" && (viewer.tier === "VIP" || viewer.tier === "PREMIUM") && sub?.currentPeriodEnd
      ? sub.currentPeriodEnd
      : null;

  return (
    <DashboardShell items={dashboardNavItems(canViewMap)} activeKey="referral" title="Invite a friend" userEmail={session.user.email}>
      <div className="min-w-0 space-y-8">
        <div className="min-w-0">
          <p className="text-xs font-black uppercase tracking-[0.18em] text-brand">Invite a friend</p>
          <h1 className="mt-2 text-3xl font-black tracking-tight sm:text-4xl">Give 3 days. Get 7 days.</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-gray-400 sm:text-base">
            When a friend joins with your link and pays for VIP or Premium, they get 3 extra days and you get 7
            extra days, added to the end of your access. Rewards land 48 hours after their payment clears.
          </p>
          {paidUntil && (
            <p className="mt-2 text-sm font-semibold text-brand">
              {viewer.tier} · Access until {formatDay(paidUntil)}
            </p>
          )}
        </div>

        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section className="min-w-0 rounded-2xl border border-brand-border bg-brand-card p-5 sm:p-6" aria-label="Your personal link">
            <h2 className="text-xs font-black uppercase tracking-[0.16em] text-gray-400">Your personal link</h2>
            <div className="mt-4 min-w-0">
              <ReferralShare link={link} code={code} />
            </div>
          </section>

          <section className="min-w-0 rounded-2xl border border-brand-border bg-brand-card p-5 sm:p-6" aria-label="Your referral totals">
            <dl className="space-y-3">
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-sm text-gray-400">Friends joined</dt>
                <dd className="text-2xl font-black">{joined}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-sm text-gray-400">Paid &amp; qualifying</dt>
                <dd className="text-2xl font-black">{qualifying}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4">
                <dt className="text-sm text-gray-400">Free days earned</dt>
                <dd className="text-2xl font-black">{freeDaysEarned}</dd>
              </div>
            </dl>
            <p className="mt-3 text-sm font-semibold text-brand">
              {weeksUsed} of {REFERRER_YEARLY_WEEK_CAP} free weeks used this year
            </p>
          </section>
        </div>

        <section className="min-w-0" aria-label="How it works">
          <h2 className="text-xl font-black tracking-tight">How it works</h2>
          <div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-3">
            {[
              { step: "1", title: "Share your link", body: "Send it to a friend who is new to BetGenius." },
              { step: "2", title: "They pay for a plan", body: "Any VIP or Premium plan counts, first payment only." },
              { step: "3", title: "You both get days", body: "+7 days for you, +3 for them, 48 hours after payment." },
            ].map((item) => (
              <div key={item.step} className="min-w-0 rounded-2xl border border-brand-border bg-brand-card p-5">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-brand text-base font-black text-on-brand">
                  {item.step}
                </span>
                <h3 className="mt-4 font-black">{item.title}</h3>
                <p className="mt-1 text-sm leading-6 text-gray-400">{item.body}</p>
              </div>
            ))}
          </div>
        </section>

        {recent.length > 0 && (
          <section className="min-w-0" aria-label="Your recent referrals">
            <h2 className="text-xl font-black tracking-tight">Your referrals</h2>
            <ul className="mt-4 divide-y divide-brand-border rounded-2xl border border-brand-border bg-brand-card">
              {recent.map((row) => (
                <li key={row.id} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-3">
                  <span className="min-w-0 break-all text-sm font-semibold">{maskEmail(row.referred.email)}</span>
                  <span className="text-sm text-gray-400">
                    {STATUS_LABEL[row.status] ?? row.status}
                    {row.status === "REWARDED" && row.referrerRewardDays > 0 ? ` · +${row.referrerRewardDays} days` : ""}
                    {" · "}
                    {formatDay(row.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="max-w-3xl text-sm leading-6 text-gray-500">
          One reward per friend. Self-referrals do not count. If a payment is refunded, the free days are removed.
          Maximum {REFERRER_YEARLY_WEEK_CAP} free weeks per year. 18+. Betting involves risk — no outcome is
          guaranteed.
        </p>
      </div>
    </DashboardShell>
  );
}
