/**
 * Late review of early-lane tips (pure decision logic).
 *
 * Early tips are written days before kickoff; teams play every ~3 days, so
 * by the late window the form/news behind a pick may be stale. The late
 * pass re-analyses with fresh data:
 *  - same selection  -> refresh copy/data in place, no admin review;
 *  - changed pick (or confidence collapse) -> private draft in the admin
 *    late-review queue; the public/pending original is untouched until an
 *    admin republishes.
 */
export const LATE_REVIEW_WINDOW_HOURS = 72; // start reviewing this close to kickoff
export const LATE_REVIEW_MIN_LEAD_HOURS = 3; // too late to change anything after this
export const LATE_REVIEW_STALE_HOURS = 36; // evidence older than this is stale
export const LATE_REVIEW_CONFIDENCE_FLOOR = 65; // same pick below this queues instead
export const MAX_LATE_REVIEWS_PER_RUN = 2;

export type LateReviewMode = "off" | "shadow" | "on";
export function lateReviewMode(value: string | undefined = process.env.LATE_REVIEW_MODE): LateReviewMode {
  return value === "off" || value === "shadow" ? value : "on";
}

export function lateReviewEligible(input: {
  status: string; kickoff: Date | null; evidenceAt: Date | null;
  categories: string[]; provenance: string | null; now: Date;
  reassessmentStatus?: string | null; hasProposal?: boolean;
}): boolean {
  if (!input.kickoff) return false;
  if (input.status !== "PUBLISHED" && input.status !== "PENDING_REVIEW") return false;
  // Paid picks keep their own gate; never auto-refresh or queue-replace them here.
  if (input.categories.some(c => c === "VIP" || c === "PREMIUM" || c === "BET_OF_THE_DAY" || c === "SAME_GAME_DOUBLE")) return false;
  const leadH = (input.kickoff.getTime() - input.now.getTime()) / 3_600_000;
  if (leadH > LATE_REVIEW_WINDOW_HOURS || leadH < LATE_REVIEW_MIN_LEAD_HOURS) return false;
  // Only stale evidence needs the expensive re-analysis. Fresh tips stand.
  if (!input.evidenceAt) return true;
  if ((input.now.getTime() - input.evidenceAt.getTime()) / 3_600_000 < LATE_REVIEW_STALE_HOURS) return false;
  // A draft already waiting on the admin is never overwritten by a new pass.
  if (input.reassessmentStatus === "REVIEW_REQUIRED" && input.hasProposal) return false;
  return true;
}

function stable(value: unknown): string {
  if (value == null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + stable(v)).join(",") + "}";
}

export function sameSelection(
  a: { marketType: string; selection: unknown },
  b: { marketType: string; selection: unknown },
): boolean {
  return a.marketType === b.marketType && stable(a.selection) === stable(b.selection);
}

export type LateReviewDraft = {
  marketType: string; selection: unknown; confidence: number;
  reasoning: string; matchPreview: string | null;
  overUnderLine: number | null; overUnderDirection: string | null;
};

export function classifyLateReview(
  original: { marketType: string; selection: unknown; confidence: number },
  draft: LateReviewDraft,
): { outcome: "REFRESH" | "QUEUE"; reason: string } {
  if (!sameSelection(original, draft))
    return { outcome: "QUEUE", reason: "Latest data changes the pick." };
  if (draft.confidence < LATE_REVIEW_CONFIDENCE_FLOOR)
    return { outcome: "QUEUE", reason: "Same pick, but confidence fell to " + draft.confidence + "% on latest data." };
  return { outcome: "REFRESH", reason: "Latest data still supports the pick." };
}

export function parseLateReviewDraft(value: unknown): LateReviewDraft | null {
  if (!value || typeof value !== "object") return null;
  const d = value as Record<string, unknown>;
  if (typeof d.marketType !== "string" || typeof d.confidence !== "number"
    || typeof d.reasoning !== "string" || d.reasoning.length < 20) return null;
  return {
    marketType: d.marketType, selection: d.selection ?? null, confidence: d.confidence,
    reasoning: d.reasoning,
    matchPreview: typeof d.matchPreview === "string" ? d.matchPreview : null,
    overUnderLine: typeof d.overUnderLine === "number" ? d.overUnderLine : null,
    overUnderDirection: typeof d.overUnderDirection === "string" ? d.overUnderDirection : null,
  };
}
