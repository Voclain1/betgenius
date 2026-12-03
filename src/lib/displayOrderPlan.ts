/**
 * The administrator's front-page order for one Lagos day. Pure and client-safe.
 *
 * Owner's direction, 3 Dec 2026: an administrator can put any pick at the top,
 * rearrange the pinned picks, or remove a pick from the top, and the site
 * follows it with no say of its own. The order is stored on each pick
 * (Prediction.displayPin, Prediction.displayDemoted) and applied first by
 * every free list (src/lib/predictionOrdering.ts adminOrderRank).
 *
 * A plan is { pinned, demoted }: pinned ids top to bottom, and the ids removed
 * from the top. Every operation returns a new plan; a pick is never both.
 */
export type DisplayOrderPlan = { pinned: string[]; demoted: string[] };

const without = (ids: readonly string[], id: string) => ids.filter((x) => x !== id);

/** Pin to the very top (or move an already pinned pick there). */
export const pinTop = (p: DisplayOrderPlan, id: string): DisplayOrderPlan => ({ pinned: [id, ...without(p.pinned, id)], demoted: without(p.demoted, id) });

/** Pin below the pinned picks already there. */
export const pinBottom = (p: DisplayOrderPlan, id: string): DisplayOrderPlan => ({ pinned: [...without(p.pinned, id), id], demoted: without(p.demoted, id) });

/** Move a pinned pick one place up (-1) or down (+1). No-op at either end or when not pinned. */
export function move(p: DisplayOrderPlan, id: string, by: -1 | 1): DisplayOrderPlan {
  const i = p.pinned.indexOf(id), j = i + by;
  if (i < 0 || j < 0 || j >= p.pinned.length) return p;
  const pinned = [...p.pinned];
  [pinned[i], pinned[j]] = [pinned[j], pinned[i]];
  return { ...p, pinned };
}

/** Back to the automatic order: neither pinned nor removed. */
export const reset = (p: DisplayOrderPlan, id: string): DisplayOrderPlan => ({ pinned: without(p.pinned, id), demoted: without(p.demoted, id) });

/** Remove from the top: listed after every other pick of the day. */
export const demote = (p: DisplayOrderPlan, id: string): DisplayOrderPlan => ({ pinned: without(p.pinned, id), demoted: [...without(p.demoted, id), id] });

/**
 * A plan checked against the picks it may touch. Throws on an unknown id or a
 * duplicate, so a stale page cannot pin a pick from another day.
 */
export function validatePlan(plan: DisplayOrderPlan, scope: ReadonlySet<string>): DisplayOrderPlan {
  const seen = new Set<string>();
  for (const id of [...plan.pinned, ...plan.demoted]) {
    if (!scope.has(id)) throw new Error(`Pick ${id} is not one of this day's front-page picks`);
    if (seen.has(id)) throw new Error(`Pick ${id} is listed twice`);
    seen.add(id);
  }
  return plan;
}

/** The stored fields for every pick in scope: pins numbered from 1, demotions flagged, the rest cleared. */
export function storedFields(plan: DisplayOrderPlan, scope: readonly string[]): Array<{ id: string; displayPin: number | null; displayDemoted: boolean }> {
  const pin = new Map(plan.pinned.map((id, i) => [id, i + 1]));
  const down = new Set(plan.demoted);
  return scope.map((id) => ({ id, displayPin: pin.get(id) ?? null, displayDemoted: down.has(id) }));
}

/** The plan a day's stored rows describe. */
export function planFromRows(rows: ReadonlyArray<{ id: string; displayPin: number | null; displayDemoted: boolean }>): DisplayOrderPlan {
  return {
    pinned: rows.filter((r) => r.displayPin != null).sort((a, b) => a.displayPin! - b.displayPin! || a.id.localeCompare(b.id)).map((r) => r.id),
    demoted: rows.filter((r) => r.displayPin == null && r.displayDemoted).map((r) => r.id),
  };
}
