"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { demote, move, pinBottom, pinTop, reset, type DisplayOrderPlan } from "@/lib/displayOrderPlan";

/**
 * Front-page order. The administrator decides which picks lead on every free
 * list for a day: pin to the top, rearrange the pins, remove a pick from the
 * top, or hand it back to the automatic order (marquee clubs, then
 * confidence). Saved per day; the site applies it before anything else.
 */
type Row = {
  id: string; homeTeam: string | null; awayTeam: string | null; leagueName: string | null;
  market: string; pick: string; confidence: number; kickoff: string | null; outcome: string | null;
  categories: string[]; marquee: boolean;
};

const DAYS = [["yesterday", "Yesterday"], ["today", "Today"], ["tomorrow", "Tomorrow"], ["day-2", "In 2 days"]] as const;
const TIME = new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit" });

export default function DisplayOrderPage() {
  const [day, setDay] = useState<string>("today");
  const [rows, setRows] = useState<Row[]>([]);
  const [plan, setPlan] = useState<DisplayOrderPlan>({ pinned: [], demoted: [] });
  const [saved, setSaved] = useState<DisplayOrderPlan>({ pinned: [], demoted: [] });
  const [status, setStatus] = useState<string>("");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setStatus("Loading…");
    const res = await fetch(`/api/admin/display-order?date=${day}`);
    if (!res.ok) { setStatus("Could not load this day."); return; }
    const data = await res.json();
    setRows(data.rows); setPlan(data.plan); setSaved(data.plan); setStatus("");
  }, [day]);
  useEffect(() => { load(); }, [load]);

  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const dirty = JSON.stringify(plan) !== JSON.stringify(saved);
  const pinnedSet = new Set(plan.pinned), demotedSet = new Set(plan.demoted);
  // Preview of the front-page order: pins, then the automatic order, then removed picks.
  const automatic = rows.filter((r) => !pinnedSet.has(r.id) && !demotedSet.has(r.id));
  const q = query.trim().toLowerCase();
  const matches = (r: Row) => !q || `${r.homeTeam} ${r.awayTeam} ${r.leagueName} ${r.pick}`.toLowerCase().includes(q);

  const save = async () => {
    setStatus("Saving…");
    const res = await fetch("/api/admin/display-order", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ date: day, ...plan }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setStatus(data.error ?? "Could not save."); return; }
    setStatus(`Saved. ${data.changed} pick${data.changed === 1 ? "" : "s"} changed; the site shows the new order now.`);
    load();
  };

  const Line = ({ r, place, kind }: { r: Row; place: number; kind: "pinned" | "auto" | "demoted" }) => (
    <li className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 ${kind === "pinned" ? "bg-brand-card" : ""} ${kind === "demoted" ? "opacity-60" : ""}`}>
      <span className="w-8 shrink-0 text-right font-mono text-sm tabular-nums text-gray-400">{place}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">
          {r.homeTeam} v {r.awayTeam}
          {r.marquee && <span className="ml-2 text-xs font-medium uppercase tracking-wide text-amber-300">Marquee</span>}
        </p>
        <p className="truncate text-xs text-gray-400">
          {r.leagueName} · {r.kickoff ? TIME.format(new Date(r.kickoff)) : "TBC"} · {r.market}: {r.pick} · {r.confidence}%
          {r.outcome && r.outcome !== "PENDING" ? ` · ${r.outcome}` : ""} · {r.categories.join(", ")}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1.5 text-xs">
        {kind === "pinned" ? (
          <>
            <button className="btn px-2 py-1" aria-label="Move up" onClick={() => setPlan(move(plan, r.id, -1))}>↑</button>
            <button className="btn px-2 py-1" aria-label="Move down" onClick={() => setPlan(move(plan, r.id, 1))}>↓</button>
            <button className="btn px-2 py-1" onClick={() => setPlan(pinTop(plan, r.id))}>To top</button>
            <button className="btn px-2 py-1" onClick={() => setPlan(reset(plan, r.id))}>Unpin</button>
            <button className="btn px-2 py-1" onClick={() => setPlan(demote(plan, r.id))}>Remove from top</button>
          </>
        ) : kind === "demoted" ? (
          <>
            <button className="btn px-2 py-1" onClick={() => setPlan(reset(plan, r.id))}>Restore</button>
            <button className="btn px-2 py-1" onClick={() => setPlan(pinTop(plan, r.id))}>Pin to top</button>
          </>
        ) : (
          <>
            <button className="btn btn-primary px-2 py-1" onClick={() => setPlan(pinTop(plan, r.id))}>Pin to top</button>
            <button className="btn px-2 py-1" onClick={() => setPlan(pinBottom(plan, r.id))}>Pin below pins</button>
            <button className="btn px-2 py-1" onClick={() => setPlan(demote(plan, r.id))}>Remove from top</button>
          </>
        )}
      </div>
    </li>
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold">Front-page order</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-400">
          Pinned picks lead on the homepage and every free category, in the order set here. Picks removed from the top go below
          everything else. The rest follow the automatic order: marquee clubs first, then confidence. VIP and Premium keep their own order.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {DAYS.map(([key, label]) => (
          <button key={key} className={`btn px-3 py-1.5 text-sm ${day === key ? "btn-primary" : ""}`}
            onClick={() => { if (!dirty || confirm("Discard unsaved changes?")) setDay(key); }}>{label}</button>
        ))}
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a team or league"
          className="ml-auto w-64 max-w-full rounded-md border border-brand-border bg-brand-bg px-3 py-1.5 text-sm" />
      </div>

      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-brand-border bg-brand-bg px-4 py-3">
        <button className="btn btn-primary" disabled={!dirty} onClick={save}>Save order</button>
        <button className="btn" disabled={!dirty} onClick={() => setPlan(saved)}>Undo changes</button>
        <button className="btn" disabled={!plan.pinned.length && !plan.demoted.length}
          onClick={() => setPlan({ pinned: [], demoted: [] })}>Clear all pins and removals</button>
        <span className="text-sm text-gray-400" role="status">{status || (dirty ? "Unsaved changes" : `${rows.length} picks`)}</span>
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-400">Pinned ({plan.pinned.length})</h2>
        {plan.pinned.length === 0 ? <p className="text-sm text-gray-500">Nothing pinned. The automatic order leads.</p> : (
          <ol className="divide-y divide-brand-border overflow-hidden rounded-xl border border-brand-border">
            {plan.pinned.map((id, i) => byId.get(id) && <Line key={id} r={byId.get(id)!} place={i + 1} kind="pinned" />)}
          </ol>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-400">Automatic order ({automatic.length})</h2>
        <ol className="divide-y divide-brand-border overflow-hidden rounded-xl border border-brand-border">
          {automatic.map((r, i) => matches(r) && <Line key={r.id} r={r} place={plan.pinned.length + i + 1} kind="auto" />)}
        </ol>
      </section>

      {plan.demoted.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-400">Removed from the top ({plan.demoted.length})</h2>
          <ol className="divide-y divide-brand-border overflow-hidden rounded-xl border border-brand-border">
            {plan.demoted.map((id, i) => byId.get(id) && <Line key={id} r={byId.get(id)!} place={plan.pinned.length + automatic.length + i + 1} kind="demoted" />)}
          </ol>
        </section>
      )}
    </div>
  );
}
