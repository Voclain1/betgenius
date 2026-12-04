"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { FullMatchGroup } from "@/lib/fullMatches";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Lagos", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " WAT" : "No kickoff";

async function post(body: Record<string, unknown>) {
  const res = await fetch("/api/admin/full-matches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const r = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof r.error === "string" ? r.error : "That did not work. Try again shortly.");
  return r;
}

export default function FullMatchesPage() {
  const [matches, setMatches] = useState<FullMatchGroup[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/full-matches");
      if (!res.ok) throw new Error("Could not load full matches");
      setMatches((await res.json()).matches); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(body: Record<string, unknown>, done: (r: any) => string) {
    setBusy(true); setNotice("");
    try { setNotice(done(await post(body))); }
    catch (e) { setNotice(e instanceof Error ? e.message : "That did not work."); }
    finally { setBusy(false); await load(); }
  }
  const dismiss = (ids: string[]) => act({ action: "DISMISS", ids }, (r) =>
    r.failed?.length ? `${r.dismissed} dismissed · ${r.failed.length} not (${r.failed[0].error})` : `${r.dismissed} dismissed.`);
  const replace = (id: string, replaceId: string, label: string) => act({ action: "REPLACE", id, replaceId }, () => `Published in place of ${label}.`);

  const waitingIds = (matches ?? []).flatMap((m) => m.waiting.map((w) => w.id));

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Full matches</h1>
        <p className="max-w-2xl text-sm text-gray-400">
          New picks for matches that already show their two free picks. They stay out of the review queue. Dismiss one and it is gone, or publish it in place of one of the picks on the site.
        </p>
        {matches && <p className="text-sm text-gray-300">{waitingIds.length} waiting on {matches.length} match{matches.length === 1 ? "" : "es"}</p>}
      </header>

      {error && <p className="text-sm text-red-300" role="alert">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-brand-border bg-brand-card px-3 py-2 text-sm text-gray-200">{notice}</p>}
      {!matches && !error && <p className="text-sm text-gray-400">Loading…</p>}
      {matches && matches.length === 0 && <p className="text-sm text-gray-400">Nothing is waiting on a full match.</p>}

      {waitingIds.length > 1 && (
        <div className="flex justify-end">
          <button className="btn btn-ghost text-sm" disabled={busy} onClick={() => dismiss(waitingIds)}>Dismiss all {waitingIds.length}</button>
        </div>
      )}

      <ul className="space-y-5">
        {(matches ?? []).map((m) => (
          <li key={m.key} className="card space-y-4">
            <div>
              <p className="text-base font-semibold">{m.fixture}</p>
              <p className="text-xs text-gray-400">{when(m.kickoff)}{m.league ? ` · ${m.league}` : ""}</p>
            </div>

            <section className="space-y-2">
              <h2 className="text-[11px] font-bold uppercase tracking-[0.14em] text-gray-500">On the site now</h2>
              <ul className="space-y-1.5">
                {m.published.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl bg-white/5 px-3 py-2 text-sm">
                    <span><span className="text-gray-400">{p.market}:</span> <b className="text-gray-100">{p.pick}</b></span>
                    <span className="text-xs text-gray-400">{p.categories.join(" · ")} · {p.price}</span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="space-y-3">
              <h2 className="text-[11px] font-bold uppercase tracking-[0.14em] text-gray-500">Waiting</h2>
              {m.waiting.map((w) => (
                <div key={w.id} className="space-y-2 rounded-xl border border-brand-border p-3">
                  <p className="text-sm"><span className="text-gray-400">{w.market}:</span> <b className="text-brand">{w.pick}</b></p>
                  <p className={`text-sm ${w.price.status === "TOO_SHORT" || w.price.status === "NO_PRICE" ? "text-red-300" : "text-gray-300"}`}>Price: {w.price.label}</p>
                  {w.problems.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-sm text-amber-300">{w.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
                  <details className="text-sm">
                    <summary className="cursor-pointer text-gray-400">Read the preview and reasoning</summary>
                    {w.matchPreview && <p className="mt-2 whitespace-pre-line text-gray-400">{w.matchPreview}</p>}
                    <p className="mt-2 whitespace-pre-line text-gray-200">{w.reasoning}</p>
                  </details>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {m.published.map((p) => (
                      <button key={p.id} className="btn btn-primary text-sm" disabled={busy || w.problems.length > 0}
                        title={w.problems.length ? "Fix this pick before it can replace one on the site" : undefined}
                        onClick={() => replace(w.id, p.id, p.pick)}>
                        Publish instead of {p.pick}
                      </button>
                    ))}
                    <Link href={`/admin/predictions/${w.id}`} className="btn btn-ghost text-sm">Edit by hand</Link>
                    <button className="btn btn-ghost text-sm" disabled={busy} onClick={() => dismiss([w.id])}>Dismiss</button>
                  </div>
                </div>
              ))}
            </section>
          </li>
        ))}
      </ul>

      <p className="text-xs text-gray-500">
        Picks that genuinely need a decision are in the <Link href="/admin/review" className="underline">review queue</Link>.
      </p>
    </div>
  );
}
