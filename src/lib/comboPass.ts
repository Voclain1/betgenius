/**
 * The combo pass: same-game combos for fixtures the early lane covered first
 * (owner decision, 30 Nov 2026).
 *
 * WHY. Combos (Combo Bets) are built by the regular engine from two picks on
 * one match, e.g. home win + over 2.5. It only did that for fixtures nobody had
 * covered, and since the five-day early horizon the early lane covers almost
 * every fixture first: assembled combos fell from 18-21 a day (21-22 Nov) to
 * 2-13 (scripts/diagnose-regular-engine.ts).
 *
 * WHAT. When an ordinary run finds nothing to generate and the Banker pass has
 * no target either, the regular engine generates a combo for an early-covered
 * fixture in the regular window: the existing REGULAR_COMBO job (several
 * markets, the two most compatible picks assembled by
 * assembleGeneratedSameGameDouble, legs hidden). The combo goes to Combo Bets
 * for review exactly like every other regular combo. The early pick is never
 * touched.
 *
 * DATA. Cached evidence only (early lane or regular lane caches), so no
 * football-API call, UNLESS the day still has COMBO_PASS_FETCH_HEADROOM
 * requests beyond the paid reserve, in which case it may refresh like any
 * regular job.
 *
 * BOUNDS. The existing per-kickoff-day combo target (adaptiveComboTarget) and
 * the per-day combo spend ceiling (DOUBLES_DAILY_QUOTA), one fixture per run,
 * one combo per fixture, one attempt per fixture. COMBO_PASS_MODE=off disables.
 */
import { lagosDateKey } from "@/lib/lagosDate";
import { leaguePriorityRank } from "@/lib/leagues";
import { matchKey } from "@/lib/slug";
import { isPaidOnlyProvenance } from "@/lib/paidOnly";
import { adaptiveComboTarget } from "@/lib/comboQuota";
import { SAME_GAME_DOUBLE } from "@/lib/comboLegs";

export const COMBO_PASS_RUN_LIMIT = 1;
export const COMBO_PASS_FETCH_HEADROOM = 1500;
export const COMBO_PASS_BACKOFF_LOCK_PREFIX = "combo-pass-retry:";
export const COMBO_PASS_RETRY_BACKOFF_MS = 6 * 3_600_000;
const H = 3_600_000;

export function comboPassMode(env: Record<string, string | undefined> = process.env): "on" | "off" {
  return (env.COMBO_PASS_MODE ?? "").trim().toLowerCase() === "off" ? "off" : "on";
}

export type ComboLedgerRow = {
  matchKey: string; fixtureApiId: number | null; leagueApiId: number | null; leagueName: string | null;
  homeTeam: string; awayTeam: string; kickoff: Date; round: string | null; status: string;
};
export type ComboFixtureRow = {
  fixtureApiId: number | null; homeTeamApiId: number | null; awayTeamApiId: number | null; kickoff: Date | null;
  status: string; provenance: string | null; marketType: string; categories: string[]; earlyLane: boolean;
};
export type ComboAttempt = { fixtureApiId: number | null; createdAt: Date };
export type ComboTarget = {
  matchKey: string; fixtureApiId: number; leagueApiId: number; leagueName: string; homeTeam: string; awayTeam: string;
  homeTeamApiId: number; awayTeamApiId: number; kickoff: Date; round: string | null;
};
export type ComboSkipReason = "OUTSIDE_WINDOW" | "NOT_YET_GENERATED" | "HAS_REGULAR_ASSESSMENT" | "HAS_COMBO" | "ALREADY_ATTEMPTED" | "BACKING_OFF" | "NO_COMPETITION" | "DAY_TARGET_MET";
export type ComboPlan = { targets: ComboTarget[]; considered: number; skipped: Partial<Record<ComboSkipReason, number>>; dayTargets: Record<string, { eligible: number; target: number; combos: number }> };

const LIVE = new Set(["DRAFT", "PENDING_REVIEW", "APPROVED", "PUBLISHED"]);

/** Same window as ordinary generation: same-day from 2h, otherwise 12-48h. */
export function inComboWindow(kickoff: Date, now: Date): boolean {
  const k = kickoff.getTime();
  if (Number.isNaN(k) || k < now.getTime() + 2 * H || k > now.getTime() + 48 * H) return false;
  return lagosDateKey(kickoff) === lagosDateKey(now) || k >= now.getTime() + 12 * H;
}

/** Which early-covered fixtures this run may build a combo for. Pure. */
export function planComboTargets(input: {
  ledger: readonly ComboLedgerRow[]; rows: readonly ComboFixtureRow[]; attempts: readonly ComboAttempt[];
  backingOff?: ReadonlySet<number>; now: Date; limit: number;
}): ComboPlan {
  const skipped: ComboPlan["skipped"] = {};
  const skip = (r: ComboSkipReason) => (skipped[r] = (skipped[r] ?? 0) + 1);
  const attempted = new Set(input.attempts.map((a) => a.fixtureApiId).filter((x): x is number => x != null));
  const byFixture = new Map<string, ComboFixtureRow[]>();
  for (const r of input.rows) {
    if (!LIVE.has(r.status) || isPaidOnlyProvenance(r.provenance)) continue;
    for (const k of [r.fixtureApiId != null ? `f${r.fixtureApiId}` : null, matchKey(r)].filter((x): x is string => !!x))
      (byFixture.get(k) ?? byFixture.set(k, []).get(k)!).push(r);
  }
  const rowsOf = (l: ComboLedgerRow) => [...new Set([...(l.fixtureApiId != null ? byFixture.get(`f${l.fixtureApiId}`) ?? [] : []), ...(byFixture.get(l.matchKey) ?? [])])];
  // Per kickoff day: eligible fixtures (generated, in window) and combos already there.
  const dayTargets: ComboPlan["dayTargets"] = {};
  for (const l of input.ledger) {
    if (!inComboWindow(l.kickoff, input.now) || l.status !== "SUCCEEDED") continue;
    const d = (dayTargets[lagosDateKey(l.kickoff)] ??= { eligible: 0, target: 0, combos: 0 });
    d.eligible++;
    if (rowsOf(l).some((r) => r.marketType === SAME_GAME_DOUBLE)) d.combos++;
  }
  for (const d of Object.values(dayTargets)) d.target = adaptiveComboTarget(d.eligible);

  const eligible: ComboTarget[] = [];
  for (const l of input.ledger) {
    if (!inComboWindow(l.kickoff, input.now)) { skip("OUTSIDE_WINDOW"); continue; }
    const rows = rowsOf(l);
    const ordinary = rows.filter((r) => r.provenance !== "GOALS_GENERATED" && r.provenance !== "BANKER_GENERATED" && !r.categories.includes(SAME_GAME_DOUBLE));
    if (l.status !== "SUCCEEDED" || l.fixtureApiId == null || ordinary.length === 0) { skip("NOT_YET_GENERATED"); continue; }
    // A fixture the regular engine generated already had its combo-or-single decision.
    if (ordinary.some((r) => !r.earlyLane)) { skip("HAS_REGULAR_ASSESSMENT"); continue; }
    if (rows.some((r) => r.categories.includes(SAME_GAME_DOUBLE) || r.marketType === SAME_GAME_DOUBLE)) { skip("HAS_COMBO"); continue; }
    if (attempted.has(l.fixtureApiId)) { skip("ALREADY_ATTEMPTED"); continue; }
    if (input.backingOff?.has(l.fixtureApiId)) { skip("BACKING_OFF"); continue; }
    if (l.leagueApiId == null || !l.leagueName) { skip("NO_COMPETITION"); continue; }
    const [homeId, awayId] = l.matchKey.split("-").map(Number);
    if (!Number.isFinite(homeId) || !Number.isFinite(awayId)) { skip("NOT_YET_GENERATED"); continue; }
    eligible.push({ matchKey: l.matchKey, fixtureApiId: l.fixtureApiId, leagueApiId: l.leagueApiId, leagueName: l.leagueName,
      homeTeam: l.homeTeam, awayTeam: l.awayTeam, homeTeamApiId: homeId, awayTeamApiId: awayId, kickoff: l.kickoff, round: l.round });
  }
  eligible.sort((a, b) => lagosDateKey(a.kickoff).localeCompare(lagosDateKey(b.kickoff)) || leaguePriorityRank(a.leagueApiId) - leaguePriorityRank(b.leagueApiId)
    || a.kickoff.getTime() - b.kickoff.getTime() || a.matchKey.localeCompare(b.matchKey));
  const planned: Record<string, number> = {};
  const targets: ComboTarget[] = [];
  for (const t of eligible) {
    const day = lagosDateKey(t.kickoff), d = dayTargets[day];
    if (!d || d.combos + (planned[day] ?? 0) >= d.target) { skip("DAY_TARGET_MET"); continue; }
    if (targets.length >= input.limit) break;
    planned[day] = (planned[day] ?? 0) + 1;
    targets.push(t);
  }
  return { targets, considered: input.ledger.length, skipped, dayTargets };
}

/** A combo-pass job, read from its stored prompt (REGULAR_COMBO with comboPass: true). */
export function readComboAttempt(prompt: string, createdAt: Date): ComboAttempt | null {
  try {
    const p = JSON.parse(prompt);
    if (p?.comboPass !== true) return null;
    return { fixtureApiId: typeof p.fixtureApiId === "number" ? p.fixtureApiId : null, createdAt };
  } catch { return null; }
}

/** Fetch only when the day keeps this much beyond the paid reserve; otherwise cached data only. */
export function comboPassMayFetch(remaining: number, paidReserve: number): boolean {
  return remaining - paidReserve >= COMBO_PASS_FETCH_HEADROOM;
}

// ── Database side ────────────────────────────────────────────────────────────

export async function selectComboTargets(now: Date = new Date(), limit = COMBO_PASS_RUN_LIMIT): Promise<ComboPlan> {
  const { prisma } = await import("@/lib/prisma");
  const { earlyLaneJobIds } = await import("@/lib/vipPremiumPipeline");
  const from = new Date(now.getTime() + 2 * H), until = new Date(now.getTime() + 48 * H);
  const [ledger, rows, jobs, backoffs] = await Promise.all([
    prisma.generationAttempt.findMany({
      where: { kickoff: { gte: from, lte: until }, status: "SUCCEEDED", fixtureApiId: { not: null } },
      select: { matchKey: true, fixtureApiId: true, leagueApiId: true, leagueName: true, homeTeam: true, awayTeam: true, kickoff: true, round: true, status: true },
    }),
    prisma.prediction.findMany({
      where: { kickoff: { gte: from, lte: until }, status: { not: "ARCHIVED" } },
      select: { fixtureApiId: true, homeTeamApiId: true, awayTeamApiId: true, kickoff: true, status: true, provenance: true, marketType: true, aiJobId: true, categories: { select: { category: true } } },
    }),
    prisma.aIJob.findMany({ where: { createdAt: { gte: new Date(now.getTime() - 4 * 24 * H) }, prompt: { contains: '"comboPass":true' } }, select: { prompt: true, createdAt: true } }),
    prisma.appLock.findMany({ where: { key: { startsWith: COMBO_PASS_BACKOFF_LOCK_PREFIX }, expiresAt: { gt: now } }, select: { key: true } }),
  ]);
  const early = await earlyLaneJobIds(rows.map((r) => r.aiJobId));
  return planComboTargets({
    ledger: ledger.filter((l) => l.kickoff).map((l) => ({ ...l, kickoff: l.kickoff! })),
    rows: rows.map((r) => ({ ...r, categories: r.categories.map((c) => c.category), earlyLane: !!r.aiJobId && early.has(r.aiJobId) })),
    attempts: jobs.map((j) => readComboAttempt(j.prompt, j.createdAt)).filter((a): a is ComboAttempt => a !== null),
    backingOff: new Set(backoffs.map((b) => Number(b.key.slice(COMBO_PASS_BACKOFF_LOCK_PREFIX.length))).filter(Number.isFinite)),
    now, limit,
  });
}

export async function backOffComboFixture(fixtureApiId: number, now: Date = new Date()): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  const key = `${COMBO_PASS_BACKOFF_LOCK_PREFIX}${fixtureApiId}`;
  const expiresAt = new Date(now.getTime() + COMBO_PASS_RETRY_BACKOFF_MS);
  await prisma.appLock.upsert({ where: { key }, create: { key, holder: "combo-pass", acquiredAt: now, expiresAt }, update: { acquiredAt: now, expiresAt } })
    .catch((error) => console.error("[combo-pass] could not record retry backoff", error));
}
