/**
 * The owner's rule (Dec 2026): a match shows at most TWO free picks. Past two,
 * a page stops reading as predictions and starts reading as guesses (one match
 * had five published singles across the ordinary, early, Goals, Banker and
 * favoured-result lanes).
 *
 * Counted: every published single a free reader can see, whatever its feed
 * (Featured, Today, Genius, Banker, Goals, Bet of the Day).
 * Not counted, by the owner's exception:
 *   - Combo Bets: the double itself and its hidden legs (SAME_GAME_DOUBLE);
 *   - the paid tiers, which choose their own games: paid-only provenance, or a
 *     row whose every category is VIP / PREMIUM.
 *
 * Enforced at the moment of publication, inside each publish transaction and
 * under the same per-fixture advisory lock the duplicate review uses, so two
 * lanes publishing the same match at once cannot both take the second slot.
 * A pick refused here is never archived or rewritten: it stays where it was
 * (PENDING_REVIEW) for an administrator, who can unpublish one of the two
 * published picks first if this one is better.
 */
import type { Prisma } from "@prisma/client";
import { isPaidOnlyProvenance } from "@/lib/paidOnly";
import { lockFixtureForPublication, sameFixtureClauses } from "@/lib/duplicatePublication";

export const FREE_SINGLES_PER_MATCH = 2;

const PAID_CATEGORIES = new Set(["VIP", "PREMIUM"]);
const COMBO = "SAME_GAME_DOUBLE";

type CapRow = { marketType: string; provenance: string | null; categories: ReadonlyArray<string | { category: string }> };
const cats = (r: CapRow) => r.categories.map((c) => (typeof c === "string" ? c : c.category));

/** Does this row take one of a match's free slots? Pure. */
export function countsAsFreeSingle(row: CapRow): boolean {
  const c = cats(row);
  if (row.marketType === COMBO || c.includes(COMBO)) return false; // a double, or a hidden combo leg
  if (isPaidOnlyProvenance(row.provenance)) return false;
  if (c.length > 0 && c.every((x) => PAID_CATEGORIES.has(x))) return false;
  return true;
}

export class FreeSingleCapError extends Error {
  constructor(public published: number) {
    super("FREE_SINGLE_CAP_REACHED");
    this.name = "FreeSingleCapError";
  }
}

export const FREE_SINGLE_CAP_MESSAGE =
  `This match already shows ${FREE_SINGLES_PER_MATCH} free picks, the most a match may show. Unpublish one of them first if this pick should replace it.`;

export const isFreeSingleCapError = (e: unknown): boolean =>
  e instanceof FreeSingleCapError || (e as { message?: string } | null)?.message === "FREE_SINGLE_CAP_REACHED";

type Identity = { id: string; fixtureApiId?: number | null; homeTeamApiId?: number | null; awayTeamApiId?: number | null; kickoff?: Date | null };
type Tx = { prediction: { findMany: (args: any) => Promise<any[]> }; $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown> };

/** Published free singles on the row's match, other than the row itself. */
export async function publishedFreeSinglesOnMatch(db: Pick<Tx, "prediction">, row: Identity): Promise<number> {
  const clauses = sameFixtureClauses(row);
  if (!clauses.length) return 0;
  const others = await db.prediction.findMany({
    where: { id: { not: row.id }, status: "PUBLISHED", OR: clauses } satisfies Prisma.PredictionWhereInput,
    select: { marketType: true, provenance: true, categories: { select: { category: true } } },
  });
  return others.filter(countsAsFreeSingle).length;
}

/**
 * Inside a publish transaction: lock the match, then refuse (throw
 * FreeSingleCapError, nothing written) when publishing this row would put a
 * third free single on it. `row` carries the categories the row will have once
 * published. A no-op for combos and paid picks.
 */
export async function assertFreeSingleRoom(tx: Tx, row: Identity & CapRow): Promise<void> {
  if (!countsAsFreeSingle(row)) return;
  await lockFixtureForPublication(tx, row);
  const published = await publishedFreeSinglesOnMatch(tx, row);
  if (published >= FREE_SINGLES_PER_MATCH) throw new FreeSingleCapError(published);
}
