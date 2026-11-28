"use client";
import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { directedOptions } from "@/lib/directedMarkets";

/**
 * "Request rewrite" control for a PENDING_REVIEW prediction — a toggle that
 * opens an optional direction box and posts to the rewrite endpoint.
 *
 * Shared by /admin/ai (freshly generated cards) and the prediction edit page so
 * the wording of the cost disclosure and the empty-note behaviour can't drift
 * between the two places an admin meets this action.
 */
export function RewriteRequest({
  predictionId,
  rewriteCount = 0,
  onDone,
  compact = false,
  home = "Home",
  away = "Away",
}: {
  predictionId: string;
  rewriteCount?: number;
  onDone?: (prediction: any, result?: any) => void;
  compact?: boolean;
  /** Team names, so the market picker reads "Wolves to win" rather than "Home win". */
  home?: string;
  away?: string;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [marketId, setMarketId] = useState("");
  const options = directedOptions(home, away);
  const chosen = options.find((o) => o.id === marketId) ?? null;
  const groups = [...new Set(options.map((o) => o.group))];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/predictions/${predictionId}/rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reviewerNote: note.trim() || undefined, ...(chosen ? { market: { marketType: chosen.marketType, selection: chosen.selection } } : {}) }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || j.error || "Rewrite failed");
      setNote("");
      setMarketId("");
      setOpen(false);
      onDone?.(j.prediction, j);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button className={`btn btn-ghost ${compact ? "text-sm" : ""}`} onClick={() => setOpen(true)}>
        <RefreshCw size={14} className="mr-1.5 inline" />
        Request rewrite{rewriteCount > 0 ? ` (${rewriteCount})` : ""}
      </button>
    );
  }

  return (
    <div className="w-full space-y-2 rounded-md border border-brand-border bg-brand-bg p-3">
      <label className="block text-sm">
        Write it as <span className="text-gray-500">(optional)</span>
        <select value={marketId} onChange={(e) => setMarketId(e.target.value)}
          className="mt-1 w-full rounded-md border border-brand-border bg-brand-card px-3 py-2 text-sm">
          <option value="">Keep the current market (or the model&apos;s choice)</option>
          {groups.map((g) => (
            <optgroup key={g} label={g}>
              {options.filter((o) => o.group === g).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </optgroup>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        Direction <span className="text-gray-500">(optional)</span>
        <textarea
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={1000}
          autoFocus
          placeholder='e.g. "focus on the injury angle", "keep it to three sentences", "lead with their away form"'
          className="mt-1 w-full rounded-md border border-brand-border bg-brand-card px-3 py-2 text-sm"
        />
      </label>
      <p className="text-xs text-gray-500">
        Your market and direction are followed as an order. The football facts still have to come from the saved data,
        and the confidence is what that data supports. Leave both empty for a plain fresh write. No new API-Football
        requests; each rewrite is one model call, and the previous draft is kept for audit.
      </p>
      {error && <div className="text-sm text-red-400">{error}</div>}
      <div className="flex justify-end gap-2">
        <button className="btn btn-ghost text-sm" disabled={busy} onClick={() => { setOpen(false); setError(null); }}>
          Cancel
        </button>
        <button className="btn btn-primary text-sm disabled:opacity-50" disabled={busy} onClick={submit}>
          {busy ? "Rewriting…" : chosen ? "Rewrite as this pick" : note.trim() ? "Rewrite with direction" : "Rewrite"}
        </button>
      </div>
    </div>
  );
}
