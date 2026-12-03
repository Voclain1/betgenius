"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { trackEngagement } from "@/lib/engagement";
import type { PersonalizationState } from "@/lib/personalizationData";
import { CompetitionPicker, MarketPicker, TeamPicker, TimezonePicker, type Option } from "@/components/personal/PreferencePickers";

export type PreferencesInitial = {
  teams: Option[];
  leagues: Option[];
  markets: string[];
  timezone: string;
};

type PreferenceLists = {
  teamIds?: number[];
  leagueIds?: number[];
  preferredMarkets?: string[];
};

type SaveBody = PreferenceLists & {
  expected?: PreferenceLists;
  timezone?: string;
  onboarding?: "complete" | "skip";
};

type PreferenceResponse = {
  preferences?: Pick<PersonalizationState, "teams" | "leagues" | "preferredMarkets" | "timezone">;
  code?: string;
  error?: string;
};

type SaveResult =
  | { ok: true; preferences: PreferencesInitial }
  | { ok: false; error: string; latest?: PreferencesInitial };

async function writePreferences(method: "PUT" | "DELETE", body?: SaveBody): Promise<SaveResult> {
  try {
    const r = await fetch("/api/preferences", {
      method,
      ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const data: PreferenceResponse | null = await r.json().catch(() => null);
    const state = data?.preferences;
    const preferences = state && {
      teams: state.teams,
      leagues: state.leagues,
      markets: state.preferredMarkets,
      timezone: state.timezone,
    };
    if (r.ok && preferences) return { ok: true, preferences };
    if (r.status === 409 && data?.code === "STALE_PREFERENCES" && preferences) {
      return { ok: false, error: "Preferences changed in another tab or device. Review the latest choices before saving.", latest: preferences };
    }
    return { ok: false, error: data?.error ?? "Could not save preferences. Try again." };
  } catch {
    return { ok: false, error: "You appear to be offline. Try again." };
  }
}

function preferenceChanges(saved: PreferencesInitial, draft: PreferencesInitial): SaveBody {
  const current = {
    teamIds: draft.teams.map(({ id }) => id).sort((a, b) => a - b),
    leagueIds: draft.leagues.map(({ id }) => id).sort((a, b) => a - b),
    preferredMarkets: [...draft.markets].sort(),
  };
  const previous = {
    teamIds: saved.teams.map(({ id }) => id).sort((a, b) => a - b),
    leagueIds: saved.leagues.map(({ id }) => id).sort((a, b) => a - b),
    preferredMarkets: [...saved.markets].sort(),
  };
  const teamChanged = current.teamIds.join() !== previous.teamIds.join();
  const leagueChanged = current.leagueIds.join() !== previous.leagueIds.join();
  const marketsChanged = current.preferredMarkets.join() !== previous.preferredMarkets.join();
  return {
    ...(teamChanged && { teamIds: current.teamIds }),
    ...(leagueChanged && { leagueIds: current.leagueIds }),
    ...(marketsChanged && { preferredMarkets: current.preferredMarkets }),
    ...(draft.timezone !== saved.timezone && { timezone: draft.timezone }),
    ...((teamChanged || leagueChanged || marketsChanged) && {
      expected: {
        ...(teamChanged && { teamIds: previous.teamIds }),
        ...(leagueChanged && { leagueIds: previous.leagueIds }),
        ...(marketsChanged && { preferredMarkets: previous.preferredMarkets }),
      },
    }),
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function added(before: Option[], after: Option[]): number {
  const b = new Set(before.map((o) => o.id));
  return after.filter((o) => !b.has(o.id)).length;
}

function Section({ id, title, description, children }: { id: string; title: string; description: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 space-y-3 border-t border-brand-border pt-6 first:border-t-0 first:pt-0">
      <div>
        <h2 className="text-base font-bold text-gray-100">{title}</h2>
        <p className="text-sm text-gray-400">{description}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * The full preferences screen. Edits are local until "Save changes", which
 * sends changed fields in one request (one transaction server-side);
 * the server-rendered dashboard picks it up on refresh without a full reload.
 */
export function PreferencesForm({ initial, competitions, popularTeams }: { initial: PreferencesInitial; competitions: Option[]; popularTeams: Option[] }) {
  const router = useRouter();
  const [saved, setSaved] = useState(initial);
  const [teams, setTeams] = useState(initial.teams);
  const [leagues, setLeagues] = useState(initial.leagues);
  const [markets, setMarkets] = useState(initial.markets);
  const [timezone, setTimezone] = useState(initial.timezone);
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" | "error"; message?: string }>({ kind: "idle" });
  const [confirmReset, setConfirmReset] = useState(false);

  const changes = preferenceChanges(saved, { teams, leagues, markets, timezone });
  const dirty = Object.keys(changes).length > 0;
  const saving = status.kind === "saving";

  const setDraft = (preferences: PreferencesInitial) => {
    setTeams(preferences.teams);
    setLeagues(preferences.leagues);
    setMarkets(preferences.markets);
    setTimezone(preferences.timezone);
  };

  const adoptPreferences = (preferences: PreferencesInitial) => {
    setSaved(preferences);
    setDraft(preferences);
  };

  const save = async () => {
    if (saving || !dirty) return;
    setStatus({ kind: "saving" });
    const res = await writePreferences("PUT", changes);
    if (!res.ok) {
      if (res.latest) adoptPreferences(res.latest);
      return setStatus({ kind: "error", message: res.error });
    }
    const newTeams = added(saved.teams, teams);
    const newLeagues = added(saved.leagues, leagues);
    for (let i = 0; i < newTeams; i++) trackEngagement("favourite_team_add", { source: "preferences" });
    for (let i = 0; i < newLeagues; i++) trackEngagement("favourite_league_add", { source: "preferences" });
    const latest = res.preferences;
    trackEngagement("preferences_update", { teams: latest.teams.length, leagues: latest.leagues.length, markets: latest.markets.length, timezone_changed: latest.timezone !== saved.timezone ? 1 : 0 });
    adoptPreferences(latest);
    setStatus({ kind: "saved" });
    router.refresh();
  };

  const reset = async () => {
    if (saving) return;
    setStatus({ kind: "saving" });
    const res = await writePreferences("DELETE");
    if (!res.ok) return setStatus({ kind: "error", message: res.error });
    adoptPreferences(res.preferences);
    setConfirmReset(false);
    setStatus({ kind: "saved", message: "Preferences reset" });
    trackEngagement("preferences_reset");
    router.refresh();
  };

  const discard = () => {
    setDraft(saved);
    setStatus({ kind: "idle" });
  };

  return (
    <div className="space-y-6 pb-24">
      <fieldset disabled={saving} className="min-w-0 space-y-6">
        <Section id="teams" title="Favourite teams" description="Their matches and predictions lead your dashboard. Following a team also enables its alerts if notifications are on.">
          <TeamPicker popular={popularTeams} selected={teams} onChange={setTeams} />
        </Section>
        <Section id="competitions" title="Favourite competitions" description="Leagues and cups to prioritise. Search to find any competition we cover.">
          <CompetitionPicker all={competitions} selected={leagues} onChange={setLeagues} />
        </Section>
        <Section id="markets" title="Preferred markets" description="Predictions in these markets rank higher. Leave empty to see every market equally.">
          <MarketPicker selected={markets} onChange={setMarkets} />
        </Section>
        <Section id="timezone" title="Timezone" description="Kickoff times and your dashboard date use this zone.">
          <TimezonePicker value={timezone} onChange={setTimezone} />
        </Section>
        <Section id="reset" title="Reset" description="Remove favourite teams and competitions and clear market and timezone choices. Saved predictions are kept.">
          {confirmReset ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-gray-300">Reset all preferences?</span>
              <button type="button" onClick={reset} className="btn border border-red-400 px-3 py-1.5 text-sm text-red-300 hover:bg-brand-card">Yes, reset</button>
              <button type="button" onClick={() => setConfirmReset(false)} className="btn btn-ghost px-3 py-1.5 text-sm">Cancel</button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmReset(true)} className="btn btn-ghost px-3 py-1.5 text-sm">Reset preferences</button>
          )}
        </Section>
      </fieldset>

      {/* Save bar: fixed on mobile so the action is always in reach, inline on wide screens. */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-brand-border surface-blur px-4 py-3 backdrop-blur md:sticky md:bottom-4 md:rounded-xl md:border">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 basis-48 text-sm" role="status" aria-live="polite">
            {status.kind === "saving" ? (
              <span className="text-gray-400">Saving…</span>
            ) : status.kind === "error" ? (
              <span className="text-red-300">{status.message}</span>
            ) : dirty ? (
              <span className="text-gray-300">Unsaved changes</span>
            ) : status.kind === "saved" ? (
              <span className="inline-flex items-center gap-1 text-brand"><Check size={14} aria-hidden /> {status.message ?? "Saved"}</span>
            ) : (
              <span className="text-gray-500">{plural(teams.length, "team")} · {plural(leagues.length, "competition")} · {plural(markets.length, "market")}</span>
            )}
          </p>
          {dirty && <button type="button" onClick={discard} disabled={saving} className="btn btn-ghost px-3 py-2 text-sm">Discard</button>}
          <button type="button" onClick={save} disabled={!dirty || status.kind === "saving"} className="btn btn-primary px-4 py-2 text-sm disabled:opacity-50">
            Save changes
          </button>
        </div>
      </div>
    </div>
  );
}

const STEPS = [
  { key: "teams", label: "Teams" },
  { key: "competitions", label: "Competitions" },
  { key: "markets", label: "Markets" },
] as const;

/**
 * First-time setup. Three short steps, every one skippable, nothing required:
 * an account is fully usable with no preferences at all. Selections are held
 * locally and saved once, on finish, so a half-finished flow leaves nothing
 * behind. Skipping records the skip so the flow is not offered again; the
 * same choices stay editable at /dashboard/preferences.
 */
export function OnboardingFlow({ initial, competitions, popularTeams }: { initial: PreferencesInitial; competitions: Option[]; popularTeams: Option[] }) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [saved, setSaved] = useState(initial);
  const [teams, setTeams] = useState(initial.teams);
  const [leagues, setLeagues] = useState(initial.leagues);
  const [markets, setMarkets] = useState(initial.markets);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const started = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    trackEngagement("onboarding_start");
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  const current = STEPS[step];

  const finish = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    const changes = preferenceChanges(saved, { teams, leagues, markets, timezone: saved.timezone });
    const res = await writePreferences("PUT", { ...changes, onboarding: "complete" });
    if (!res.ok) {
      if (res.latest) {
        setSaved(res.latest);
        setTeams(res.latest.teams);
        setLeagues(res.latest.leagues);
        setMarkets(res.latest.markets);
        setStep(0);
      }
      setBusy(false);
      return setError(res.error);
    }
    trackEngagement("onboarding_complete", { teams: teams.length, leagues: leagues.length, markets: markets.length });
    router.replace("/dashboard");
    router.refresh();
  };

  const skip = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    const res = await writePreferences("PUT", { onboarding: "skip" });
    if (!res.ok) {
      setBusy(false);
      return setError(res.error);
    }
    trackEngagement("onboarding_skip", { step: current.key });
    router.replace("/dashboard");
    router.refresh();
  };

  const lastStep = step === STEPS.length - 1;
  const selectedCount = current.key === "teams" ? teams.length : current.key === "competitions" ? leagues.length : markets.length;

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-2xl flex-col sm:min-h-0">
      {/* Progress: a segmented bar plus words, so it reads without colour. */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-gray-400">
          <span>
            Step {step + 1} of {STEPS.length} · <span className="text-gray-300">{current.label}</span>
          </span>
          <button type="button" onClick={skip} disabled={busy} className="min-h-9 px-1 font-semibold text-gray-400 hover:text-gray-100">
            Skip setup
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5" role="progressbar" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={step + 1} aria-label="Setup progress">
          {STEPS.map((s, i) => (
            <span key={s.key} className={`h-1 rounded-full ${i <= step ? "bg-brand" : "bg-brand-border"}`} />
          ))}
        </div>
      </div>

      <div className="flex-1 py-8 sm:flex-none">
        {current.key === "competitions" && (
          <div className="space-y-4">
            <div>
              <h1 ref={heading} tabIndex={-1} className="text-2xl font-black tracking-tight focus:outline-none">Which competitions do you follow?</h1>
              <p className="text-sm text-gray-400">Choose the competitions you want in For You.</p>
            </div>
            <CompetitionPicker all={competitions} selected={leagues} onChange={setLeagues} />
          </div>
        )}
        {current.key === "teams" && (
          <div className="space-y-4">
            <div>
              <h1 ref={heading} tabIndex={-1} className="text-2xl font-black tracking-tight focus:outline-none">Your favourite teams</h1>
              <p className="text-sm text-gray-400">Clubs or national teams. Their matches lead your dashboard.</p>
            </div>
            <TeamPicker popular={popularTeams} selected={teams} onChange={setTeams} />
          </div>
        )}
        {current.key === "markets" && (
          <div className="space-y-4">
            <div>
              <h1 ref={heading} tabIndex={-1} className="text-2xl font-black tracking-tight focus:outline-none">Markets you prefer</h1>
              <p className="text-sm text-gray-400">Optional. Leave these blank if you want to see all markets.</p>
            </div>
            <MarketPicker selected={markets} onChange={setMarkets} />
            <p className="text-sm text-gray-400">Predictions are match assessments, never guarantees.</p>
          </div>
        )}
        {error && <p className="mt-4 text-sm text-red-300" role="alert">{error}</p>}
      </div>

      <div className="sticky bottom-0 -mx-4 flex items-center gap-3 border-t border-brand-border surface-blur px-4 py-3 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:px-0">
        {step > 0 ? (
          <button type="button" onClick={() => setStep((s) => s - 1)} disabled={busy} className="btn btn-ghost px-3 py-2.5 text-sm">
            <ArrowLeft size={16} aria-hidden /> Back
          </button>
        ) : (
          <span />
        )}
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden text-xs text-gray-500 sm:inline">{selectedCount} selected</span>
          <button type="button" onClick={lastStep ? finish : () => setStep(step + 1)} disabled={busy} className="btn btn-primary px-5 py-2.5 text-sm disabled:opacity-60">
            {busy ? "Saving…" : lastStep ? "Finish" : "Next"} {!busy && <ArrowRight size={16} aria-hidden />}
          </button>
        </div>
      </div>
    </div>
  );
}
