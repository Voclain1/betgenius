import { loadReviewQueue } from "@/lib/reviewQueue";
import { loadPaidSupplyForecast } from "@/lib/paidSupplyForecast";
import { paidAlertRecipients } from "@/lib/paidOpsAlert";
import { loadPaidFunnel } from "@/lib/paidFunnelData";
import PaidPicksClient from "./PaidPicksClient";
import { vipPremiumQuotaRemaining, VIP_PREMIUM_DAILY_SPEND_CAP } from "@/lib/vipPremiumPipeline";
import { paidAdminFixNote } from "@/lib/paidAdminControls";
import { loadTopGameSuggestions } from "@/lib/paidTopGamesData";

export const dynamic = "force-dynamic";

const DAY = ["Today", "Tomorrow", "Day after tomorrow"];
const MEDALS = [["PLATINUM", "Platinum"], ["GOLD", "Gold"], ["SILVER", "Silver"], ["BRONZE", "Bronze"]] as const;

export default async function PaidPicksPage() {
  const [queue, days, warningEmails, funnel, quotaRemaining, suggestions] = await Promise.all([
    loadReviewQueue(), loadPaidSupplyForecast().catch(() => []), paidAlertRecipients().catch(() => []),
    loadPaidFunnel().catch(() => null), vipPremiumQuotaRemaining().catch(() => 0), loadTopGameSuggestions().catch(() => []),
  ]);
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-black text-gray-100">Paid Picks Review</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-400">Decide the VIP and Premium picks that are waiting. Nothing here reaches subscribers until you approve it.</p>
      </div>
      <section className="space-y-3">
        <h2 className="text-xl font-bold text-gray-100">Picks by day</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {days.map((d) => (
            <div key={d.day} className="card space-y-2">
              <h3 className="font-bold text-gray-100">{DAY[d.offset] ?? d.day}</h3>
              <p className="text-sm text-gray-300">VIP: <strong className="text-gray-100">{d.publishedVip}</strong> · Premium: <strong className="text-gray-100">{d.publishedPremium}</strong></p>
              <p className="text-sm text-gray-400">{MEDALS.map(([k, label]) => `${label} ${d.byMetal[k]}`).join(" · ")}</p>
              {d.awaitingReview > 0 && <p className="text-sm text-amber-300">{d.awaitingReview} pick{d.awaitingReview === 1 ? "" : "s"} waiting for your decision.</p>}
              {(d.publishedVip < 4 || d.publishedPremium < 3) && <p className="text-sm text-amber-300">This day looks thin so far. More picks can still arrive when bookmaker prices open, usually about a day before kickoff.</p>}
            </div>
          ))}
        </div>
      </section>
      {funnel && (
        <section className="space-y-3">
          <h2 className="text-xl font-bold text-gray-100">Why picks are thin</h2>
          <p className="max-w-3xl text-sm text-gray-400">
            The latest paid-pick check{funnel.lastRunAt ? ` (${new Date(funnel.lastRunAt).toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} Lagos time)` : ""}:
            looked at <strong className="text-gray-100">{funnel.lookedAt}</strong> games,{" "}
            <strong className="text-gray-100">{funnel.couldTry}</strong> could be tried,{" "}
            <strong className="text-gray-100">{funnel.freshPrice}</strong> had a fresh bookmaker price,{" "}
            <strong className="text-gray-100">{funnel.strongEnough}</strong> were strong enough for a paid pick.
            Today so far: {funnel.triedToday} tried, {funnel.publishedToday} published
            {funnel.lateAddsToday > 0 ? `, ${funnel.lateAddsToday} added late (inside 12 hours of kickoff)` : ""}.
          </p>
          {funnel.stoppedBecause.length > 0 && (
            <ul className="space-y-1 text-sm text-gray-300">
              {funnel.stoppedBecause.slice(0, 6).map((r) => (
                <li key={r.label}>{r.label}: <strong className="text-gray-100">{r.count}</strong></li>
              ))}
            </ul>
          )}
        </section>
      )}
      <PaidPicksClient suggestions={suggestions} picks={queue.paidReview} warningEmails={warningEmails} controls={{ quotaRemaining, spendCap: VIP_PREMIUM_DAILY_SPEND_CAP, fixNote: paidAdminFixNote(funnel?.stoppedBecause.map((r) => r.label) ?? []) }} />
    </div>
  );
}
