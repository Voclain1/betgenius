"use client";
import { useEffect, useState } from "react";
import { BOOKING_CATEGORIES, bookingCategoryLabel } from "@/lib/bookingCodes";
type Row = { id: string; bookmaker: string; code: string; label: string; audience: string; category: string; totalOdds: number | null; legsJson: unknown[] | null; bookedAt: string | null; settledResult: string | null; validFor: string; expiresAt: string; active: boolean };
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
export default function AdminBookingCodes() {
  const [rows, setRows] = useState<Row[]>([]);
  const [form, setForm] = useState({ bookmaker: "SPORTYBET", code: "", label: "Banker", audience: "FREE", category: "BANKER", totalOdds: "", validFor: today(), expiresAt: "", legs: "", bookedAt: "" });
  const [msg, setMsg] = useState("");
  const load = async () => setRows((await fetch("/api/admin/booking-codes").then((r) => r.json())).codes ?? []);
  useEffect(() => { load(); }, []);
  const parseLegs = () => form.legs.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
    const [fixture, market, selection, kickoffWAT, odds] = line.split("|").map((x) => x?.trim());
    return { fixture, market, selection, kickoffWAT, ...(odds ? { odds: Number(odds) } : {}) };
  });
  const save = async () => {
    const legs = parseLegs();
    if (legs.some((l) => !l.fixture || !l.market || !l.selection || !l.kickoffWAT)) { setMsg("Each leg needs: fixture | market | selection | kick-off WAT | odds (optional)."); return; }
    const expiresAt = form.expiresAt ? new Date(form.expiresAt).toISOString() : new Date(`${form.validFor}T22:59:00.000Z`).toISOString();
    const { legs: _legsText, bookedAt, ...rest } = form;
    const r = await fetch("/api/admin/booking-codes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...rest, totalOdds: form.totalOdds ? Number(form.totalOdds) : null, legs: legs.length ? legs : undefined, bookedAt: bookedAt ? new Date(bookedAt).toISOString() : undefined, expiresAt }) });
    setMsg(r.ok ? "Saved. It shows to its audience until expiry." : "Could not save — check the code and legs format.");
    if (r.ok) { setForm({ ...form, code: "", legs: "" }); load(); }
  };
  const settle = async (row: Row, settledResult: string | null) => { await fetch("/api/admin/booking-codes", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: row.id, settledResult }) }); load(); };
  const toggle = async (row: Row) => { await fetch("/api/admin/booking-codes", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: row.id, active: !row.active }) }); load(); };
  const field = "w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2";
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Booking codes</h1>
      <p className="text-sm text-gray-400">Build the slip on SportyBet, Bet9ja, BetKing or 1xBet yourself, copy its booking code, paste it here. Never enter a bookmaker password anywhere on BetGenius. Premium codes never show to VIP or free users.</p></div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label>Bookmaker<select className={field} value={form.bookmaker} onChange={(e) => setForm({ ...form, bookmaker: e.target.value })}><option value="SPORTYBET">SportyBet</option><option value="BET9JA">Bet9ja</option><option value="BETKING">BetKing</option><option value="1XBET">1xBet</option></select></label>
        <label>Audience<select className={field} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}><option value="FREE">Free</option><option value="VIP">VIP</option><option value="PREMIUM">Premium only</option></select></label>
        <label>Category<select className={field} value={form.category} onChange={(e)=>setForm({...form,category:e.target.value,label:bookingCategoryLabel(e.target.value),audience:e.target.value==="VIP"?"VIP":e.target.value==="PREMIUM"?"PREMIUM":"FREE"})}>{BOOKING_CATEGORIES.map((c)=><option key={c} value={c}>{bookingCategoryLabel(c)}</option>)}</select></label><label>Label<input className={field} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
        <label>Booking code<input className={field} placeholder="Paste code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></label>
        <label>Total odds (optional)<input className={field} inputMode="decimal" placeholder="e.g. 4.50" value={form.totalOdds} onChange={(e) => setForm({ ...form, totalOdds: e.target.value })} /></label>
        <label>Valid for (Lagos date)<input type="date" className={field} value={form.validFor} onChange={(e) => setForm({ ...form, validFor: e.target.value })} /></label>
        <label>Expires (optional)<input type="datetime-local" className={field} value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} /></label>
        <label>Booked at (optional, defaults to now)<input type="datetime-local" className={field} value={form.bookedAt} onChange={(e) => setForm({ ...form, bookedAt: e.target.value })} /></label>
      </div>
      <label className="block">Legs on the slip — one per line, in kick-off order: fixture | market | selection | kick-off WAT | odds (optional)
        <textarea className={field} rows={5} placeholder={"Arsenal vs Chelsea | Over 2.5 Goals | Over 2.5 | 31 Dec, 8:00 pm | 1.85"} value={form.legs} onChange={(e) => setForm({ ...form, legs: e.target.value })} />
      </label>
      <button className="btn btn-primary" onClick={save} disabled={!form.code}>Save booking code</button>
      {msg && <p className="text-sm">{msg}</p>}
      <div className="space-y-2">{rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-border p-3">
          <span><strong>{r.bookmaker}</strong> · {r.category} · {r.audience} · {r.label} · <span className="font-mono font-bold">{r.code}</span>{r.totalOdds ? ` · ${r.totalOdds}` : ""}{Array.isArray(r.legsJson) && r.legsJson.length ? ` · ${r.legsJson.length} legs` : ""} · {r.validFor.slice(0, 10)} · {r.active ? "live" : "off"}{r.settledResult ? ` · ${r.settledResult}` : ""}</span>
          <span className="flex flex-wrap gap-1">
            {(["WON", "LOST", "VOID"] as const).map((v) => <button key={v} className="btn" onClick={() => settle(r, r.settledResult === v ? null : v)}>{v}</button>)}
            <button className="btn" onClick={() => toggle(r)}>{r.active ? "Switch off" : "Switch on"}</button>
          </span>
        </div>))}</div>
    </div>
  );
}
