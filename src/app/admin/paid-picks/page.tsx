import { loadReviewQueue } from "@/lib/reviewQueue";
import { loadPaidSupplyForecast } from "@/lib/paidSupplyForecast";
import { paidAlertRecipients } from "@/lib/paidOpsAlert";
import PaidPicksClient from "./PaidPicksClient";

export const dynamic = "force-dynamic";

const DAY = ["Today", "Tomorrow", "Day after tomorrow"];
const MEDALS = [["PLATINUM", "Platinum"], ["GOLD", "Gold"], ["SILVER", "Silver"], ["BRONZE", "Bronze"]] as const;

export default async function PaidPicksPage() {
  const [queue, days, warningEmails] = await Promise.all([
    loadReviewQueue(), loadPaidSupplyForecast().catch(() => []), paidAlertRecipients().catch(() => []),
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
      <PaidPicksClient picks={queue.paidReview} warningEmails={warningEmails} />
    </div>
  );
}
