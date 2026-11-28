"use client";
import { withLeagueConfirm } from "@/lib/leagueConfirm";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { LEAGUE_CATALOGUE, LEAGUE_TIER_LABELS } from "@/lib/leagues";
import { MarketSelectionFields, emptyMarketFormState, type MarketFormState } from "@/components/MarketSelectionFields";
import { isValidSelection, type MarketType } from "@/lib/markets";
import { RewriteRequest } from "@/components/RewriteRequest";
import { EDITOR_PRESERVED_TAGS, isComboPrediction } from "@/lib/comboAdmin";
import { GOALS } from "@/lib/goalsCategory";
import { HIDDEN_LEG_MESSAGE, isHiddenComboLeg } from "@/lib/comboLegs";
import { BACKUP_MODEL_WARNING, isBackupModel } from "@/lib/ai/backupModel";

const CATS = ["FEATURED", "GENIUS", "TODAY", "BANKER", "VIP", "PREMIUM"] as const;

type ArchivedDraft = {
  matchPreview: string | null;
  reasoning: string;
  market: string;
  pick: string;
  confidence: number;
  replacedAt: string;
  reviewerNote: string | null;
};

const LEAGUE_TIERS = Array.from(new Set(LEAGUE_CATALOGUE.map((l) => l.tier))).map((tier) => ({
  tier,
  label: LEAGUE_TIER_LABELS[tier] ?? tier,
  leagues: LEAGUE_CATALOGUE.filter((l) => l.tier === tier),
}));

type Prediction = {
  id: string;
  status: string;
  market: string;
  pick: string;
  marketType: MarketType;
  selection: unknown;
  overUnder: string | null;
  ouLine: number | null;
  ouDirection: string | null;
  confidence: number;
  reasoning: string;
  matchPreview: string | null;
  leagueApiId: number | null;
  leagueName: string | null;
  homeTeam: string | null;
  awayTeam: string | null;
  kickoff: string | null;
  contextComplete: boolean;
  aiJob?: { model: string | null } | null;
  evidenceReview?: {
    status: "ready" | "needs-freshness-review" | "missing-sporting-evidence" | "no-saved-snapshot";
    homeRecentMatches: number; awayRecentMatches: number;
    homeSeasonStats: boolean; awaySeasonStats: boolean;
    h2hMeetings: number; leagueTableRowsForFixture: number; domesticTables: number;
    historical?: { classification: string; label: string; warning: string | null;
      reasons: Array<{ code: string; detail: string }>; review: { kind: string; reason: string; at: string } | null } | null;
    freshness?: Array<{ part: string; status: string; ageHours: number | null; toleranceHours: number | null; supersededBy: string | null; unverifiedMatch?: string | null }> | null;
  } | null;
  manualSettlementOnly: boolean;
  outcome: string;
  finalHomeScore: number | null;
  finalAwayScore: number | null;
  settledAt: string | null;
  settledBy: { name: string | null; email: string } | null;
  settlementNote: string | null;
  rewriteCount: number;
  rewriteRequestedAt: string | null;
  rewriteRequestedBy: { name: string | null; email: string } | null;
  previousDrafts: ArchivedDraft[] | null;
  categories: { category: string }[];
  fixture?: { homeTeam?: { name: string }; awayTeam?: { name: string }; league?: { name: string }; kickoff?: string } | null;
};

const OUTCOME_STYLES: Record<string, string> = {
  PENDING: "bg-brand-border text-gray-300",
  WON: "bg-emerald-500/20 text-emerald-300",
  LOST: "bg-red-500/20 text-red-300",
  VOID: "bg-gray-500/20 text-gray-300",
};

export default function EditPrediction({ params }: { params: { id: string } }) {
  const router = useRouter();
  const [p, setP] = useState<Prediction | null>(null);
  const [form, setForm] = useState<{
    confidence: number; reasoning: string; matchPreview: string; categories: string[];
    leagueApiId: number | undefined; leagueName: string;
    homeTeam: string; awayTeam: string; kickoff: string;
  } | null>(null);
  const [market, setMarket] = useState<MarketFormState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Outcome of the last "Send as notification" press. Not part of `error`:
  // "already queued earlier today" is a success, and showing it in red would
  // read as a failure of an action that behaved exactly as designed.
  const [notifyState, setNotifyState] = useState<string | null>(null);
  const [settleForm, setSettleForm] = useState({ outcome: "PENDING", homeScore: "", awayScore: "" });
  const [settleBusy, setSettleBusy] = useState(false);
  const [settleError, setSettleError] = useState<string | null>(null);

  const load = async () => {
    const j = await fetch(`/api/admin/predictions/${params.id}`).then((r) => r.json());
    if (j.error) { setError(j.error); return; }
    const pred = j.prediction;
    setP(pred);
    setForm({
      confidence: pred.confidence,
      reasoning: pred.reasoning,
      matchPreview: pred.matchPreview ?? "",
      // BET_OF_THE_DAY and SAME_GAME_DOUBLE are excluded from the editable set
      // on purpose: neither has a checkbox, and leaving them in this array
      // would send a value the PATCH schema rejects. The API re-attaches both
      // on save for rows that hold them (see mergeEditedCategories). GOALS is
      // excluded for the same schema reason, but is never re-attached: the API
      // re-derives it from the saved market (src/lib/goalsCategory.ts).
      categories: pred.categories
        .map((c: any) => c.category)
        .filter((c: string) => !(EDITOR_PRESERVED_TAGS as readonly string[]).includes(c) && c !== GOALS),
      leagueApiId: pred.leagueApiId ?? undefined,
      leagueName: pred.leagueName ?? "",
      homeTeam: pred.homeTeam ?? "",
      awayTeam: pred.awayTeam ?? "",
      kickoff: pred.kickoff ? new Date(pred.kickoff).toISOString().slice(0, 16) : "",
    });
    setMarket({
      marketType: pred.marketType ?? "OTHER",
      selection: pred.marketType && pred.marketType !== "OTHER" ? pred.selection : null,
      otherMarket: pred.marketType === "OTHER" ? pred.market : "",
      otherPick: pred.marketType === "OTHER" ? pred.pick : "",
      ouLine: pred.ouLine?.toString() ?? "",
      ouDirection: (pred.ouDirection as "OVER" | "UNDER") ?? "OVER",
    });
    setSettleForm({
      outcome: pred.outcome ?? "PENDING",
      homeScore: pred.finalHomeScore?.toString() ?? "",
      awayScore: pred.finalAwayScore?.toString() ?? "",
    });
  };
  useEffect(() => { load(); }, [params.id]);

  const toggleCategory = (c: string) => {
    if (!form) return;
    setForm({
      ...form,
      categories: form.categories.includes(c) ? form.categories.filter((x) => x !== c) : [...form.categories, c],
    });
  };

  const save = async () => {
    if (!form || !market) return;
    // A Combo Bet's market is its two legs, fixed at assembly, and it always
    // stays in Combo Bets, so it needs neither market fields nor a category.
    const combo = !!p && isComboPrediction(p);
    // A hidden combo leg has no editable categories (src/lib/comboLegs.ts):
    // none are required and none are sent.
    const hiddenLeg = !!p && isHiddenComboLeg(p.marketType, p.categories.map((c) => c.category));
    if (!combo) {
      // A row filed under Goals alone may be saved with no editorial category
      // while its market still qualifies; the API refuses the save otherwise.
      const goalsOnlyRow = !!p?.categories?.some((c) => c.category === GOALS);
      if (form.categories.length === 0 && !goalsOnlyRow && !hiddenLeg) { setError("Select at least one category."); return; }
      if (market.marketType === "OTHER") {
        if (!market.otherMarket || !market.otherPick) { setError("Market and pick are required."); return; }
      } else if (!isValidSelection(market.marketType, market.selection)) {
        setError("Finish the selection for the chosen market type.");
        return;
      }
      if (!market.ouLine) { setError("Over/Under line is required."); return; }
    }

    setBusy(true);
    setError(null);
    try {
      const res = await withLeagueConfirm((leagueConfirmed) => fetch(`/api/admin/predictions/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "EDIT",
          patch: {
            leagueConfirmed,
            confidence: form.confidence,
            reasoning: form.reasoning,
            matchPreview: form.matchPreview,
            ...(hiddenLeg ? {} : { categories: form.categories }),
            leagueApiId: form.leagueApiId ?? null,
            leagueName: form.leagueName || null,
            homeTeam: form.homeTeam || null,
            awayTeam: form.awayTeam || null,
            kickoff: form.kickoff ? new Date(form.kickoff).toISOString() : null,
            ...(combo
              ? {}
              : {
                  marketType: market.marketType,
                  selection: market.marketType === "OTHER" ? undefined : market.selection,
                  otherMarket: market.marketType === "OTHER" ? market.otherMarket : undefined,
                  otherPick: market.marketType === "OTHER" ? market.otherPick : undefined,
                  ouLine: Number(market.ouLine),
                  ouDirection: market.ouDirection,
                }),
          },
        }),
      }));
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || j.error || "Save failed");
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const settle = async () => {
    const correctionReason = prompt("Reason for this settlement or correction (at least 8 characters):");
    if (!correctionReason || correctionReason.trim().length < 8) return;
    setSettleBusy(true);
    setSettleError(null);
    try {
      const res = await fetch(`/api/admin/predictions/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SETTLE",
          patch: {
            correctionReason,
            outcome: settleForm.outcome,
            finalHomeScore: settleForm.homeScore !== "" ? Number(settleForm.homeScore) : null,
            finalAwayScore: settleForm.awayScore !== "" ? Number(settleForm.awayScore) : null,
          },
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error?.message || j.error || "Failed to set outcome");
      await load();
    } catch (e: any) {
      setSettleError(e.message);
    } finally {
      setSettleBusy(false);
    }
  };

  const act = async (action: "APPROVE" | "PUBLISH" | "ARCHIVE") => {
    const res = await fetch(`/api/admin/predictions/${params.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (!res.ok) alert((await res.json().catch(() => null))?.error ?? `${action.toLowerCase()} failed`);
    load();
  };

  /**
   * Move the single Bet of the Day slot onto this prediction.
   *
   * Confirmed rather than fired on one click: pinning silently un-pins
   * whatever held the slot before, and that displaced pick does not come back
   * on its own. The admin should know they are replacing something.
   */
  const pinBetOfTheDay = async () => {
    if (!confirm("Pin this as Bet of the Day? The current Bet of the Day will be replaced and will not return on its own.")) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/predictions/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PIN_BET_OF_THE_DAY" }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setError(j?.error ?? "Could not pin as Bet of the Day");
      else load();
    } finally {
      setBusy(false);
    }
  };

  /**
   * Feature this prediction as an editorial notification.
   *
   * ENQUEUES ONLY. The request creates a NotificationEvent through the normal
   * pipeline and returns; nothing here sends a push, and the delivery happens
   * on the dispatcher's own schedule after every recipient's preferences,
   * quiet hours, entitlement and caps have been applied. An admin page that
   * called web-push directly would bypass all of them.
   *
   * Safe to press twice: the server keys the event on (prediction, day) and
   * upserts, so a repeat reports `alreadyBroadcast` instead of sending again.
   * The confirm is there because a broadcast reaches everyone opted into
   * editorial alerts at once and cannot be recalled - not because the repeat
   * itself is dangerous.
   */
  const featureAsNotification = async () => {
    if (!confirm("Send this to everyone who opted into top-prediction alerts? This cannot be recalled.")) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/predictions/${params.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "NOTIFY_TOP_PREDICTION" }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) setError(j?.error ?? "Could not feature this as a notification");
      else setNotifyState(j.alreadyBroadcast ? "Already queued earlier today — nothing sent again." : `Queued as a ${String(j.source).toLowerCase().replace(/_/g, " ")} alert.`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm("Delete this prediction? This cannot be undone.")) return;
    await fetch(`/api/admin/predictions/${params.id}`, { method: "DELETE" });
    router.push("/admin/predictions");
  };

  const isBetOfTheDay = !!p?.categories?.some((c) => c.category === "BET_OF_THE_DAY");
  const kickedOff = !!p?.kickoff && new Date(p.kickoff).getTime() <= Date.now();
  const isCombo = !!p && isComboPrediction(p);
  const isHiddenLeg = !!p && isHiddenComboLeg(p.marketType, p.categories.map((c) => c.category));

  if (error && !p) return <div className="card text-red-400">{error}</div>;
  if (!p || !form || !market) return <div className="text-gray-400">Loading…</div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Link href="/admin/predictions" className="text-sm text-gray-400 hover:underline">← Back to predictions</Link>
          <h1 className="mt-1 text-2xl font-bold">
            {p.homeTeam ? `${p.homeTeam} vs ${p.awayTeam}` : p.fixture?.homeTeam?.name ? `${p.fixture.homeTeam.name} vs ${p.fixture.awayTeam?.name}` : "Edit prediction"}
          </h1>
          {(p.leagueName ?? p.fixture?.league?.name) && <p className="text-sm text-gray-400">{p.leagueName ?? p.fixture?.league?.name}</p>}
        </div>
        <span className="chip bg-brand-border">{p.status}</span>
      </div>

      {(p.evidenceReview?.historical
        ? ["FRESHNESS_UNCERTAIN", "EVIDENCE_INSUFFICIENT", "SNAPSHOT_UNAVAILABLE"].includes(p.evidenceReview.historical.classification)
        : p.evidenceReview ? p.evidenceReview.status !== "ready" : !p.contextComplete) && (
        <div className="card flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div className="text-sm text-gray-200">
            {p.evidenceReview?.historical ? (
              <>
                <b>{p.evidenceReview.historical.label}.</b> {p.evidenceReview.historical.warning}
                {p.evidenceReview.historical.reasons.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-gray-300">
                    {p.evidenceReview.historical.reasons.map((r) => <li key={r.code}>{r.detail}</li>)}
                  </ul>
                )}
                <p className="mt-2 text-xs text-gray-400">
                  This is an administrator note only; it is never shown publicly and does not change the prediction.{" "}
                  {p.evidenceReview.historical.review
                    ? `Reviewed ${new Date(p.evidenceReview.historical.review.at).toLocaleDateString("en-GB")}: ${p.evidenceReview.historical.review.reason}`
                    : <a className="underline" href="/admin/evidence-review">Review in Evidence review</a>}
                </p>
              </>
            ) : p.evidenceReview?.status === "needs-freshness-review" ? (
              <>
                <b>Saved football evidence exists, but its freshness needs review.</b>{" "}
                The prediction was generated with recorded statistics or match results.
                Check the saved data against the fixture date before approving.
              </>
            ) : p.evidenceReview?.status === "missing-sporting-evidence" ? (
              <>
                <b>No usable football results or season statistics were saved for this prediction.</b>{" "}
                Its reasoning may contain unsupported claims. Verify the claimed form,
                scorelines and league positions independently before any approval.
              </>
            ) : (
              <>
                <b>Generation evidence could not be verified from the saved snapshot.</b>{" "}
                Review all specific claims before approval; this does not prove
                the model used no real data.
              </>
            )}
            {p.evidenceReview && p.evidenceReview.status !== "no-saved-snapshot" && (
              <p className="mt-2 text-xs text-gray-400">
                Saved evidence: home recent matches {p.evidenceReview.homeRecentMatches},
                away recent matches {p.evidenceReview.awayRecentMatches};
                season statistics {p.evidenceReview.homeSeasonStats ? "home" : "none"}
                {p.evidenceReview.awaySeasonStats ? " + away" : ""};
                head-to-head meetings {p.evidenceReview.h2hMeetings};
                played table rows {p.evidenceReview.leagueTableRowsForFixture};
                domestic league records {p.evidenceReview.domesticTables}.
              </p>
            )}
            {p.evidenceReview?.freshness && (
              <p className="mt-1 text-xs text-gray-400">
                Freshness at generation:{" "}
                {p.evidenceReview.freshness.map((f) => {
                  const label = { homeTeam: "home team", awayTeam: "away team", standings: "standings", h2h: "head-to-head" }[f.part] ?? f.part;
                  const age = f.ageHours == null ? "" : ` ${f.ageHours}h old${f.toleranceHours != null ? ` (limit ${f.toleranceHours}h)` : ""}`;
                  const sup = f.supersededBy ? `, missing the match of ${f.supersededBy.slice(0, 10)}`
                    : f.unverifiedMatch ? `, outcome of the match of ${f.unverifiedMatch.slice(0, 10)} not yet confirmed` : "";
                  return `${label} ${f.status}${age}${sup}`;
                }).join("; ")}.
              </p>
            )}
          </div>
        </div>
      )}

      {isBackupModel(p.aiJob?.model) && (
        <p className="flex items-start gap-2 text-sm text-amber-300">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-400" aria-hidden />
          <span>
            <b>{BACKUP_MODEL_WARNING}.</b> Written by the fallback model ({p.aiJob?.model}) while the main ones were
            unavailable. It reads the evidence less carefully: check the pick against both teams&apos; league form and
            the odds before approving, or ask for a rewrite.
          </span>
        </p>
      )}

      {market.marketType === "OTHER" && (
        <div className="card flex items-start gap-3 border-brand-border bg-brand-card/50">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-gray-400" />
          <div className="text-sm text-gray-300">
            <b>Manual settlement only.</b> "Other" market tips are never auto-resolved — you'll need to set the outcome yourself once the match finishes.
          </div>
        </div>
      )}

      <div className="card grid gap-3 md:grid-cols-2">
        <label className="text-sm">Home team
          <input value={form.homeTeam} onChange={(e) => setForm({ ...form, homeTeam: e.target.value })}
            className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
        </label>
        <label className="text-sm">Away team
          <input value={form.awayTeam} onChange={(e) => setForm({ ...form, awayTeam: e.target.value })}
            className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
        </label>
        <label className="text-sm md:col-span-2">Kickoff
          <input type="datetime-local" value={form.kickoff} onChange={(e) => setForm({ ...form, kickoff: e.target.value })}
            className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
        </label>

        {isCombo ? (
          <div className="text-sm md:col-span-2">
            <div className="mb-1">Combo Bet</div>
            <div className="rounded-md border border-brand-border bg-brand-bg px-3 py-2">{p.pick}</div>
            <p className="mt-1 text-xs text-gray-500">
              The two legs are fixed when the combo is assembled and are what settlement reads, so they can&apos;t be edited here.
              This pick always stays in Combo Bets; the categories below are optional extra feeds.
            </p>
          </div>
        ) : (
          <MarketSelectionFields value={market} onChange={setMarket} homeTeam={form.homeTeam} awayTeam={form.awayTeam} />
        )}

        <label className="text-sm">Confidence %
          <input type="number" min={0} max={100} value={form.confidence}
            onChange={(e) => setForm({ ...form, confidence: Number(e.target.value) })}
            className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
        </label>
        <label className="text-sm md:col-span-2">League
          <select value={form.leagueApiId ?? "Other"}
            onChange={(e) => {
              if (e.target.value === "Other") { setForm({ ...form, leagueApiId: undefined, leagueName: "" }); return; }
              const found = LEAGUE_CATALOGUE.find((l) => l.id === Number(e.target.value));
              setForm({ ...form, leagueApiId: found?.id, leagueName: found?.name ?? "" });
            }}
            className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2">
            <option value="Other">None / other</option>
            {LEAGUE_TIERS.map((g) => (
              <optgroup key={g.tier} label={g.label}>
                {g.leagues.map((l) => <option key={l.id} value={l.id}>{l.name}{l.country !== "World" ? ` (${l.country})` : ""}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="text-sm md:col-span-2">Reasoning
          <textarea rows={4} value={form.reasoning} onChange={(e) => setForm({ ...form, reasoning: e.target.value })}
            className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
        </label>
        <label className="text-sm md:col-span-2">Match preview
          <textarea rows={4} value={form.matchPreview} onChange={(e) => setForm({ ...form, matchPreview: e.target.value })}
            className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
        </label>
        {isHiddenLeg ? (
          <div className="md:col-span-2">
            <div className="mb-1 text-sm">Categories</div>
            <p className="text-sm text-gray-400">{HIDDEN_LEG_MESSAGE}</p>
          </div>
        ) : (
        <div className="md:col-span-2">
          <div className="mb-1 text-sm">Categories <span className="text-gray-500">(show this tip in multiple feeds at once)</span></div>
          <div className="flex flex-wrap gap-3">
            {CATS.map((c) => (
              <label key={c} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={form.categories.includes(c)} onChange={() => toggleCategory(c)} />
                {c}
              </label>
            ))}
          </div>
          <p className="mt-1 text-xs text-gray-500">
            {p?.categories?.some((c) => c.category === GOALS) ? "Also in Goals. " : ""}
            Goals is set automatically: an Over 1.5 or Over 2.5 total-goals market joins it on save, and any other market leaves it.
          </p>
        </div>
        )}
        {error && <div className="md:col-span-2 text-sm text-red-400">{error}</div>}
        <div className="md:col-span-2 flex justify-end gap-2">
          <button disabled={busy} onClick={save} className="btn btn-primary disabled:opacity-50">
            {busy ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>

      <div className="card space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm uppercase text-gray-400">Result</h3>
          <span className={`chip ${OUTCOME_STYLES[p.outcome] ?? OUTCOME_STYLES.PENDING}`}>{p.outcome}</span>
        </div>

        {p.outcome === "PENDING" && (
          <div className="flex items-start gap-3 rounded-md border border-brand-border bg-brand-bg p-3 text-sm text-gray-300">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-gray-400" />
            <span>
              {/* settlementNote first: manualSettlementOnly no longer implies an
                  "Other" market — the settle route now also sets it when
                  auto-settlement gives up, and that note carries the real
                  reason. Fall back to the Other-market wording only when no
                  note was written. */}
              {p.settlementNote
                ? p.settlementNote
                : p.manualSettlementOnly
                  ? 'Manual settlement required — "Other" market tips are never auto-resolved.'
                  : "Awaiting auto-settlement — checked daily once kickoff is a few hours past."}
            </span>
          </div>
        )}

        {p.settledAt && (
          <p className="text-xs text-gray-500">
            Settled {new Date(p.settledAt).toLocaleString()} — {p.settledBy ? `manually by ${p.settledBy.name ?? p.settledBy.email}` : "auto"}
          </p>
        )}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="text-sm">Outcome
            <select value={settleForm.outcome} onChange={(e) => setSettleForm({ ...settleForm, outcome: e.target.value })}
              className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2">
              {["PENDING", "WON", "LOST", "VOID"].map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          </label>
          <label className="text-sm">{p.homeTeam ?? "Home"} score
            <input type="number" min={0} step={1} value={settleForm.homeScore}
              onChange={(e) => setSettleForm({ ...settleForm, homeScore: e.target.value })}
              className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
          </label>
          <label className="text-sm">{p.awayTeam ?? "Away"} score
            <input type="number" min={0} step={1} value={settleForm.awayScore}
              onChange={(e) => setSettleForm({ ...settleForm, awayScore: e.target.value })}
              className="mt-1 w-full rounded-md border border-brand-border bg-brand-bg px-3 py-2" />
          </label>
          <div className="flex items-end">
            <button disabled={settleBusy} onClick={settle} className="btn btn-primary w-full disabled:opacity-50">
              {settleBusy ? "Saving…" : "Save outcome"}
            </button>
          </div>
        </div>
        {settleError && <div className="text-sm text-red-400">{settleError}</div>}
      </div>

      {(p.previousDrafts?.length ?? 0) > 0 && (
        <div className="card space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm uppercase text-gray-400">Draft history</h3>
            <span className="chip bg-brand-border">{p.rewriteCount} rewrite{p.rewriteCount === 1 ? "" : "s"}</span>
          </div>
          {p.rewriteRequestedAt && (
            <p className="text-xs text-gray-500">
              Last rewrite {new Date(p.rewriteRequestedAt).toLocaleString()}
              {p.rewriteRequestedBy ? ` — requested by ${p.rewriteRequestedBy.name ?? p.rewriteRequestedBy.email}` : ""}
            </p>
          )}
          <p className="text-xs text-gray-500">Superseded drafts, oldest first. The version above is the current one.</p>
          <ol className="space-y-3">
            {p.previousDrafts!.map((d, i) => (
              <li key={i} className="rounded-md border border-brand-border bg-brand-bg p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
                  <span className="chip bg-brand-border">v{i + 1}</span>
                  <span>{new Date(d.replacedAt).toLocaleString()}</span>
                  <span className="text-gray-500">·</span>
                  <span>{d.market}: <b className="text-gray-300">{d.pick}</b> @ {d.confidence}%</span>
                </div>
                {d.reviewerNote ? (
                  <p className="mt-2 border-l-2 border-brand pl-2 text-xs italic text-gray-300">
                    Direction given: “{d.reviewerNote}”
                  </p>
                ) : (
                  <p className="mt-2 text-xs italic text-gray-500">Plain regenerate — no direction given.</p>
                )}
                <p className="mt-2 whitespace-pre-wrap text-sm text-gray-400">{d.reasoning}</p>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="card flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {/* Refused by the API once the match has started (reviewBlockedByKickoff). */}
          <button className="btn btn-ghost text-sm disabled:opacity-40" disabled={kickedOff} title={kickedOff ? "The match has started: archive it instead" : undefined} onClick={() => act("APPROVE")}>Approve</button>
          <button className="btn btn-primary text-sm disabled:opacity-40" disabled={kickedOff} title={kickedOff ? "The match has started: archive it instead" : undefined} onClick={() => act("PUBLISH")}>Publish</button>
          {kickedOff && <span className="text-xs text-gray-500">Kicked off — can no longer be approved or published</span>}
          <button className="btn btn-ghost text-sm" onClick={() => act("ARCHIVE")}>Archive</button>
          {/* Only a published pick can hold the slot — the API enforces this
              too; disabling here just avoids offering an action that will be
              refused. */}
          <button
            className="btn btn-ghost text-sm disabled:opacity-40"
            disabled={busy || p.status !== "PUBLISHED" || isBetOfTheDay}
            title={p.status !== "PUBLISHED" ? "Publish this prediction first" : isBetOfTheDay ? "Already the Bet of the Day" : "Replace the current Bet of the Day with this pick"}
            onClick={pinBetOfTheDay}
          >
            {isBetOfTheDay ? "★ Bet of the Day" : "Pin as Bet of the Day"}
          </button>
          {/* Separate from the pin on purpose. Pinning decides what the Bet of
              the Day IS; this decides whether it is worth interrupting people
              for. Most pinned picks should never be pressed here — the
              editorial cap is one push a day. */}
          <button
            className="btn btn-ghost text-sm disabled:opacity-40"
            disabled={busy || p.status !== "PUBLISHED" || p.outcome !== "PENDING"}
            title={
              p.status !== "PUBLISHED"
                ? "Publish this prediction first"
                : p.outcome !== "PENDING"
                  ? "This prediction has already been settled"
                  : "Queue an editorial alert through the notification pipeline"
            }
            onClick={featureAsNotification}
          >
            Send as notification
          </button>
        </div>
        <button className="text-sm text-red-400 hover:underline" onClick={remove}>Delete prediction</button>
      </div>

      {notifyState && <p className="text-sm text-brand" role="status">{notifyState}</p>}

      {p.status === "PENDING_REVIEW" && (
        <div className="card space-y-2">
          <h3 className="text-sm uppercase text-gray-400">Not happy with this draft?</h3>
          <RewriteRequest predictionId={p.id} rewriteCount={p.rewriteCount} home={p.homeTeam ?? p.fixture?.homeTeam?.name ?? undefined} away={p.awayTeam ?? p.fixture?.awayTeam?.name ?? undefined} onDone={() => load()} />
        </div>
      )}
    </div>
  );
}
