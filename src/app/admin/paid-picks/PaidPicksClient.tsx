"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { QueueItem } from "@/lib/reviewQueue";
import { paidAdminConfirmText, type PaidAdminAction } from "@/lib/paidAdminControls";

const MEDAL: Record<string, string> = {
  PLATINUM: "Platinum — our strongest picks. Premium members only.",
  GOLD: "Gold — very strong picks.",
  SILVER: "Silver — good picks that passed every check.",
  BRONZE: "Bronze — good, but just below the usual bar. Your call.",
};
const when = (iso: string | null) => iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " Nigeria time" : "Time not set";

async function post(body: unknown) {
  const res = await fetch("/api/admin/predictions/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const r = await res.json().catch(() => ({}));
  if (!res.ok || r.failed?.length) throw new Error(r.failed?.[0]?.error || r.error || "That did not work. Nothing was changed.");
}

export default function PaidPicksClient({ picks, warningEmails, controls }: { picks: QueueItem[]; warningEmails: string[]; controls: { quotaRemaining: number; spendCap: number; fixNote: string } }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<{ pick: QueueItem; action: "VIP" | "PREMIUM" | "REJECT" } | null>(null);
  const [manual, setManual] = useState<PaidAdminAction | null>(null);

  async function run() {
    if (!confirm) return;
    const { pick, action } = confirm;
    setBusy(pick.id); setNote("");
    try {
      if (action === "REJECT") await post({ ids: [pick.id], action: "ARCHIVE" });
      else {
        // Put the pick in the chosen paid group first, then publish it.
        await post({ ids: [pick.id], action: "MANAGE_CATEGORIES", add: action === "PREMIUM" ? ["PREMIUM"] : ["VIP", "PREMIUM"], remove: action === "PREMIUM" ? ["VIP"] : [] });
        await post({ ids: [pick.id], action: "PUBLISH" });
      }
      setConfirm(null);
      setNote(action === "REJECT" ? "Rejected. Subscribers will not see it." : `Done. ${action === "PREMIUM" ? "Premium" : "VIP and Premium"} members can now see it.`);
      router.refresh();
    } catch (e) { setNote(e instanceof Error ? e.message : "That did not work."); }
    finally { setBusy(""); }
  }


  async function runManual() {
    if (!manual) return;
    setBusy("manual"); setNote("");
    try {
      const res = await fetch("/api/admin/paid-picks/actions", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: manual, confirm: true, idempotencyKey: crypto.randomUUID() }) });
      const r = await res.json().catch(() => ({}));
      setNote(r.message || r.error || "That did not work. Nothing was forced through.");
      setManual(null); router.refresh();
    } catch { setNote("That did not work. Nothing was forced through."); }
    finally { setBusy(""); }
  }

  async function testEmail() {
    setBusy("email"); setNote("");
    const res = await fetch("/api/admin/paid-picks/test-email", { method: "POST" });
    const r = await res.json().catch(() => ({}));
    setNote(r.ok ? `Test email sent to ${r.to.join(", ")}.` : "No working warning inbox is set up yet.");
    setBusy("");
  }

  return (
    <div className="space-y-8">
      {note && <p className="rounded-xl border border-brand-border bg-brand-card p-3 text-sm text-gray-100" role="status">{note}</p>}

      <section className="card space-y-3">
        <h2 className="text-xl font-bold text-gray-100">Generate, retry or fix</h2>
        <p className="text-sm text-gray-300">You can run the paid-pick check yourself at any time. It refreshes bookmaker prices and tries again through the normal route. <strong className="text-gray-100">The quality bar does not move</strong> — same checks, same medals, Bronze still waits for your decision, published picks are never changed.</p>
        <p className="text-sm text-gray-400">{controls.fixNote} Tries left today: <strong className="text-gray-100">{controls.quotaRemaining} of {controls.spendCap}</strong>. One manual run every 10 minutes.</p>
        <div className="flex flex-wrap gap-2">
          <button disabled={!!busy} onClick={() => setManual("generate")} className="rounded-lg bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">Generate now</button>
          <button disabled={!!busy} onClick={() => setManual("retry")} className="rounded-lg border border-brand-border px-4 py-2 text-sm font-bold text-gray-100 disabled:opacity-50">Retry last check</button>
          <button disabled={!!busy} onClick={() => setManual("fix")} className="rounded-lg border border-brand-border px-4 py-2 text-sm font-bold text-gray-100 disabled:opacity-50">Fix and re-check</button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-bold text-gray-100">Picks waiting for your decision ({picks.length})</h2>
        {!picks.length && <p className="card text-sm text-gray-300">Nothing is waiting. Every paid pick has been decided.</p>}
        {picks.map((p) => {
          const r = p.paidReview!;
          return (
            <article key={p.id} className="card space-y-3">
              <div>
                <h3 className="text-lg font-bold text-gray-100">{p.fixture}</h3>
                <p className="text-sm text-gray-400">{p.league ?? "League not named"} · {when(p.kickoff)}</p>
              </div>
              <p className="text-base font-semibold text-gray-100">Pick: {p.pick}</p>
              <p className="text-sm text-amber-300">{MEDAL[r.metal ?? "BRONZE"] ?? MEDAL.BRONZE}</p>
              <ul className="space-y-1 text-sm text-gray-300">
                {r.howSure != null && <li>How sure we are: <strong className="text-gray-100">{Math.round(r.howSure)}%</strong></li>}
                {r.bookmakersAgree != null && <li>Bookmakers agree: <strong className="text-gray-100">{Math.round(r.bookmakersAgree)}%</strong>{r.bookmakerCount ? ` (${r.bookmakerCount} bookmakers)` : ""}</li>}
                {(p.price.median ?? r.fairPrice) != null && <li>Price: <strong className="text-gray-100">{(p.price.median ?? r.fairPrice)!.toFixed(2)}</strong></li>}
                <li>Why it is waiting: good pick, but it needs your decision before subscribers see it.</li>
              </ul>
              <div className="flex flex-wrap gap-2">
                <button disabled={!!busy} onClick={() => setConfirm({ pick: p, action: "VIP" })} className="rounded-lg bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">Approve for VIP</button>
                <button disabled={!!busy} onClick={() => setConfirm({ pick: p, action: "PREMIUM" })} className="rounded-lg border border-brand-border px-4 py-2 text-sm font-bold text-gray-100 disabled:opacity-50">Approve for Premium</button>
                <button disabled={!!busy} onClick={() => setConfirm({ pick: p, action: "REJECT" })} className="rounded-lg border border-red-500/50 px-4 py-2 text-sm font-bold text-red-300 disabled:opacity-50">Reject</button>
              </div>
            </article>
          );
        })}
      </section>

      <section className="card space-y-3">
        <h2 className="text-xl font-bold text-gray-100">Warning emails</h2>
        {warningEmails.length
          ? <p className="text-sm text-gray-300"><span className="font-bold text-emerald-300">Working.</span> Warnings go to {warningEmails.join(", ")}.</p>
          : <p className="text-sm text-gray-300"><span className="font-bold text-red-300">Not set up.</span> No real admin inbox was found, so warnings cannot be sent.</p>}
        <button disabled={!!busy || !warningEmails.length} onClick={testEmail} className="rounded-lg border border-brand-border px-4 py-2 text-sm font-bold text-gray-100 disabled:opacity-50">Send me a test email</button>
      </section>


      {manual && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-brand-border bg-brand-card p-5">
            <h2 className="text-lg font-bold text-gray-100">Are you sure?</h2>
            <p className="text-sm text-gray-300">{paidAdminConfirmText(manual, controls.quotaRemaining, controls.spendCap)}</p>
            <div className="flex gap-2">
              <button disabled={!!busy} onClick={runManual} className="rounded-lg bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">{busy ? "Working…" : "Yes, do it"}</button>
              <button disabled={!!busy} onClick={() => setManual(null)} className="rounded-lg border border-brand-border px-4 py-2 text-sm font-bold text-gray-100">Cancel</button>
            </div>
          </div>
        </div>
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-brand-border bg-brand-card p-5">
            <h2 className="text-lg font-bold text-gray-100">Are you sure?</h2>
            <p className="text-sm text-gray-300">
              {confirm.action === "REJECT"
                ? <>Reject <strong className="text-gray-100">{confirm.pick.pick}</strong> in {confirm.pick.fixture}? Subscribers will not see it.</>
                : <>{confirm.action === "PREMIUM" ? "Premium" : "VIP and Premium"} members will see: <strong className="text-gray-100">{confirm.pick.fixture} — {confirm.pick.pick}</strong>.</>}
            </p>
            <div className="flex gap-2">
              <button disabled={!!busy} onClick={run} className="rounded-lg bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">{busy ? "Working…" : "Yes, do it"}</button>
              <button disabled={!!busy} onClick={() => setConfirm(null)} className="rounded-lg border border-brand-border px-4 py-2 text-sm font-bold text-gray-100">Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
