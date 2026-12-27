"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { QueueItem } from "@/lib/reviewQueue";
import { paidAdminConfirmText, type PaidAdminAction } from "@/lib/paidAdminControls";
import type { TopGameSuggestion } from "@/lib/paidTopGames";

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

export default function PaidPicksClient({ picks, suggestions, warningEmails, controls }: { picks: QueueItem[]; suggestions: TopGameSuggestion[]; warningEmails: string[]; controls: { quotaRemaining: number; spendCap: number; fixNote: string } }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<{ pick: QueueItem; action: "VIP" | "PREMIUM" | "REJECT" } | null>(null);
  const [manual, setManual] = useState<PaidAdminAction | null>(null);
  const [cur, setCur] = useState<{ game: TopGameSuggestion; market: string; odds: string; books: string; conf: string; reason: string; metal: "SILVER" | "BRONZE" } | null>(null);
  async function createCurated() {
    if (!cur) return;
    const [kind, side, line] = cur.market.split(":");
    const selection = kind === "ASIAN_HANDICAP" ? { value: side, line: Number(line) }
      : kind === "DOUBLE_CHANCE" ? { value: side === "HOME" ? "HOME_OR_DRAW" : "AWAY_OR_DRAW" }
      : kind === "OVER_UNDER" ? { direction: side, line: Number(line) }
      : kind === "BTTS" ? { value: side } : { value: side };
    if (!window.confirm(`Create ${cur.metal.toLowerCase()} pick for ${cur.game.homeTeam} v ${cur.game.awayTeam} at odds ${cur.odds}? It will wait below for your final approval — subscribers see nothing yet.`)) return;
    setBusy("curated"); setNote("");
    try {
      const res = await fetch("/api/admin/paid-picks/curated", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ sourcePredictionId: cur.game.id, marketType: kind, selection, odds: Number(cur.odds), bookmakers: Number(cur.books),
          confidence: Number(cur.conf), reasoning: cur.reason, metal: cur.metal, confirm: true, idempotencyKey: crypto.randomUUID() }) });
      const r = await res.json().catch(() => ({}));
      setNote(r.message || r.error || "That did not work."); if (r.ok) setCur(null); router.refresh();
    } catch { setNote("That did not work. Nothing was posted."); } finally { setBusy(""); }
  }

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

      <section className="card space-y-3">
        <h2 className="text-xl font-bold text-gray-100">Top games with no paid pick (next 2–5 days)</h2>
        <p className="text-sm text-gray-300">Big games the system has not qualified for paid yet. You can create a tip yourself — for example Chelsea +0.5 or +1 — with real odds. It becomes Silver or Bronze and waits for your final approval below. Nothing posts automatically.</p>
        {!suggestions.length && <p className="text-sm text-gray-400">No gaps right now — every top game in the next 2–5 days already has a paid pick, or none are scheduled yet.</p>}
        {suggestions.map((g) => (
          <article key={g.id} className="space-y-2 rounded-xl border border-brand-border p-3">
            <p className="font-bold text-gray-100">{g.homeTeam} v {g.awayTeam}</p>
            <p className="text-sm text-gray-400">{g.leagueName} · {when(g.kickoff)} · {g.why}</p>
            {cur?.game.id !== g.id
              ? <button disabled={!!busy} onClick={() => setCur({ game: g, market: "ASIAN_HANDICAP:AWAY:0.5", odds: "", books: "3", conf: "70", reason: "", metal: "BRONZE" })} className="rounded-lg bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">Create paid tip</button>
              : <div className="grid gap-2 sm:grid-cols-2">
                  <label className="text-sm text-gray-300">Market / pick
                    <select value={cur.market} onChange={(e) => setCur({ ...cur, market: e.target.value })} className="mt-1 w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2 text-gray-100">
                      <option value="ASIAN_HANDICAP:HOME:0.5">{g.homeTeam} +0.5</option><option value="ASIAN_HANDICAP:HOME:1">{g.homeTeam} +1</option>
                      <option value="ASIAN_HANDICAP:AWAY:0.5">{g.awayTeam} +0.5</option><option value="ASIAN_HANDICAP:AWAY:1">{g.awayTeam} +1</option>
                      <option value="ASIAN_HANDICAP:HOME:-0.5">{g.homeTeam} -0.5</option><option value="ASIAN_HANDICAP:AWAY:-0.5">{g.awayTeam} -0.5</option>
                      <option value="DOUBLE_CHANCE:HOME">{g.homeTeam} or Draw</option><option value="DOUBLE_CHANCE:AWAY">{g.awayTeam} or Draw</option>
                      <option value="DRAW_NO_BET:HOME">{g.homeTeam} (draw no bet)</option><option value="DRAW_NO_BET:AWAY">{g.awayTeam} (draw no bet)</option>
                      <option value="MATCH_WINNER:HOME">{g.homeTeam} to win</option><option value="MATCH_WINNER:AWAY">{g.awayTeam} to win</option>
                      <option value="OVER_UNDER:OVER:2.5">Over 2.5 Goals</option><option value="OVER_UNDER:UNDER:2.5">Under 2.5 Goals</option>
                      <option value="BTTS:YES">Both teams to score — Yes</option>
                    </select></label>
                  <label className="text-sm text-gray-300">Real odds (required)<input inputMode="decimal" placeholder="e.g. 1.65" value={cur.odds} onChange={(e) => setCur({ ...cur, odds: e.target.value })} className="mt-1 w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2 text-gray-100" /></label>
                  <label className="text-sm text-gray-300">Bookmakers quoting<input inputMode="numeric" value={cur.books} onChange={(e) => setCur({ ...cur, books: e.target.value })} className="mt-1 w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2 text-gray-100" /></label>
                  <label className="text-sm text-gray-300">Confidence %<input inputMode="numeric" value={cur.conf} onChange={(e) => setCur({ ...cur, conf: e.target.value })} className="mt-1 w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2 text-gray-100" /></label>
                  <label className="text-sm text-gray-300">Metal<select value={cur.metal} onChange={(e) => setCur({ ...cur, metal: e.target.value as "SILVER" | "BRONZE" })} className="mt-1 w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2 text-gray-100"><option value="BRONZE">Bronze — labelled risk</option><option value="SILVER">Silver — strong (odds 1.30+, 70%+, 3+ books)</option></select></label>
                  <label className="text-sm text-gray-300 sm:col-span-2">Why this pick?<textarea value={cur.reason} onChange={(e) => setCur({ ...cur, reason: e.target.value })} placeholder="Fact, what it means, risk, verdict — subscribers read this." className="mt-1 w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2 text-gray-100" rows={3} /></label>
                  <div className="flex gap-2 sm:col-span-2"><button disabled={!!busy} onClick={createCurated} className="rounded-lg bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50">Create — waits for my approval</button>
                  <button disabled={!!busy} onClick={() => setCur(null)} className="rounded-lg border border-brand-border px-4 py-2 text-sm font-bold text-gray-100">Cancel</button></div>
                </div>}
          </article>))}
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
