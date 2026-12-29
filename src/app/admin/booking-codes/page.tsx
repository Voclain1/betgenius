"use client";
import { useEffect, useState } from "react";
type Row = { id: string; bookmaker: string; code: string; label: string; audience: string; category: string; totalOdds: number | null; validFor: string; expiresAt: string; active: boolean };
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
export default function AdminBookingCodes() {
  const [rows, setRows] = useState<Row[]>([]);
  const [form, setForm] = useState({ bookmaker: "SPORTYBET", code: "", label: "Banker", audience: "FREE", category: "BANKER", totalOdds: "", validFor: today(), expiresAt: "" });
  const [msg, setMsg] = useState("");
  const load = async () => setRows((await fetch("/api/admin/booking-codes").then((r) => r.json())).codes ?? []);
  useEffect(() => { load(); }, []);
  const save = async () => {
    const expiresAt = form.expiresAt ? new Date(form.expiresAt).toISOString() : new Date(`${form.validFor}T22:59:00.000Z`).toISOString();
    const r = await fetch("/api/admin/booking-codes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, totalOdds: form.totalOdds ? Number(form.totalOdds) : null, expiresAt }) });
    setMsg(r.ok ? "Saved. It shows to its audience until expiry." : "Could not save — check the code format.");
    if (r.ok) { setForm({ ...form, code: "" }); load(); }
  };
  const toggle = async (row: Row) => { await fetch("/api/admin/booking-codes", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: row.id, active: !row.active }) }); load(); };
  const field = "w-full rounded-lg border border-brand-border bg-brand-bg px-3 py-2";
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Booking codes</h1>
      <p className="text-sm text-gray-400">Build the slip on SportyBet, Bet9ja, BetKing or 1xBet yourself, copy its booking code, paste it here. Never enter a bookmaker password anywhere on BetGenius. Premium codes never show to VIP or free users.</p></div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label>Bookmaker<select className={field} value={form.bookmaker} onChange={(e) => setForm({ ...form, bookmaker: e.target.value })}><option value="SPORTYBET">SportyBet</option><option value="BET9JA">Bet9ja</option><option value="BETKING">BetKing</option><option value="1XBET">1xBet</option></select></label>
        <label>Audience<select className={field} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })}><option value="FREE">Free</option><option value="VIP">VIP</option><option value="PREMIUM">Premium only</option></select></label>
        <label>Category<select className={field} value={form.category} onChange={(e)=>setForm({...form,category:e.target.value,label:e.target.options[e.target.selectedIndex].text})}><option value="GENIUS">Genius</option><option value="GOALS">Goals</option><option value="BTTS">BTTS</option><option value="DOUBLE_CHANCE">Double Chance</option><option value="BANKER">Banker</option><option value="VIP">VIP</option><option value="PREMIUM">Premium</option></select></label><label>Label<input className={field} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} /></label>
        <label>Booking code<input className={field} placeholder="Paste code" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></label>
        <label>Total odds (optional)<input className={field} inputMode="decimal" placeholder="e.g. 4.50" value={form.totalOdds} onChange={(e) => setForm({ ...form, totalOdds: e.target.value })} /></label>
        <label>Valid for (Lagos date)<input type="date" className={field} value={form.validFor} onChange={(e) => setForm({ ...form, validFor: e.target.value })} /></label>
        <label>Expires (optional)<input type="datetime-local" className={field} value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} /></label>
      </div>
      <button className="btn btn-primary" onClick={save} disabled={!form.code}>Save booking code</button>
      {msg && <p className="text-sm">{msg}</p>}
      <div className="space-y-2">{rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-border p-3">
          <span><strong>{r.bookmaker}</strong> · {r.category} · {r.audience} · {r.label} · <span className="font-mono font-bold">{r.code}</span>{r.totalOdds ? ` · ${r.totalOdds}` : ""} · {r.validFor.slice(0, 10)} · {r.active ? "live" : "off"}</span>
          <button className="btn" onClick={() => toggle(r)}>{r.active ? "Switch off" : "Switch on"}</button>
        </div>))}</div>
    </div>
  );
}
