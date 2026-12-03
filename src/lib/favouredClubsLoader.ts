/**
 * Server-side refresh of the standings-based favoured teams
 * (src/lib/marqueeClubs.ts FAVOURED_LEAGUES). Reads the cached league tables
 * only; never calls the football provider. Refreshed at most every
 * REFRESH_MS per server instance, and never throws: on a failure the last
 * set (or the fixed marquee list alone) is used.
 */
import { prisma } from "@/lib/prisma";
import { FAVOURED_LEAGUES, favouredFromStandings, setDynamicFavoured } from "@/lib/marqueeClubs";
import type { LeagueStandingRow } from "@/lib/enrichment";

const REFRESH_MS = 30 * 60_000;
let loadedAt = 0;
let inFlight: Promise<void> | null = null;

export async function loadFavouredTeams(now: number = Date.now()): Promise<void> {
  if (now - loadedAt < REFRESH_MS) return;
  inFlight ??= (async () => {
    try {
      const leagues = await prisma.leagueEnrichmentCache.findMany({
        where: { leagueApiId: { in: Object.keys(FAVOURED_LEAGUES).map(Number) }, fetchedAt: { not: null } },
        select: { leagueApiId: true, standingsJson: true },
      });
      const ids = leagues.flatMap((l) => favouredFromStandings(l.leagueApiId, (l.standingsJson as unknown as LeagueStandingRow[] | null) ?? []));
      setDynamicFavoured(ids);
      loadedAt = Date.now();
    } catch (err) {
      console.error("[favoured-clubs] could not read standings; using the fixed list", err);
      loadedAt = Date.now() - REFRESH_MS + 60_000; // retry in a minute
    } finally {
      inFlight = null;
    }
  })();
  await inFlight;
}
