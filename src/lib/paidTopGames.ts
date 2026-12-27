/**
 * Admin-curated top games (Voclain, 27 Dec 2026).
 * System suggests big games 2-5 days out with NO qualified paid pick yet.
 * Admin may generate/choose a tip (incl. Asian handicap Chelsea +0.5/+1)
 * because rigid gates miss obvious value on marquee games. Curated picks are
 * never Platinum/Gold: Silver (strong admin call, odds >=1.30) or Bronze
 * (labelled risk), odds required, explicit confirm + audit, then they wait
 * in Paid Picks Review for final approve/reject. Nothing auto-posts.
 */
import { isValidSelection, type MarketType } from "@/lib/markets";
export type TopGameRow = {
  id: string; fixtureApiId: number | null; leagueApiId: number | null; leagueName: string | null;
  homeTeam: string | null; awayTeam: string | null; homeTeamApiId: number | null; awayTeamApiId: number | null;
  kickoff: Date; confidence: number; categories: string[]; status: string; leagueRank: number; priced: boolean;
};
export type TopGameSuggestion = Omit<TopGameRow, "kickoff"> & { kickoff: string; score: number; why: string };
const LIVE = new Set(["DRAFT", "PENDING_REVIEW", "APPROVED", "PUBLISHED"]);
export function suggestTopGames(rows: readonly TopGameRow[], now = new Date(), limit = 12): TopGameSuggestion[] {
  const from = now.getTime() + 48 * 3600e3, to = now.getTime() + 120 * 3600e3;
  const byFixture = new Map<string, TopGameRow[]>();
  for (const r of rows) {
    const k = r.fixtureApiId ? `f${r.fixtureApiId}` : `${r.homeTeam}|${r.awayTeam}|${r.kickoff.toISOString()}`;
    byFixture.set(k, [...(byFixture.get(k) ?? []), r]);
  }
  const out: TopGameSuggestion[] = [];
  for (const group of byFixture.values()) {
    const best = [...group].sort((a, b) => b.confidence - a.confidence)[0];
    if (best.kickoff.getTime() < from || best.kickoff.getTime() > to) continue;
    // Already has a qualified/live paid pick -> not a gap.
    if (group.some((r) => LIVE.has(r.status) && r.categories.some((c) => c === "VIP" || c === "PREMIUM"))) continue;
    const score = Math.max(0, 60 - best.leagueRank) + best.confidence + (best.priced ? 15 : 0);
    out.push({ ...best, kickoff: best.kickoff.toISOString(), score,
      why: `${best.leagueName ?? "Top league"} · no paid pick yet · system confidence ${best.confidence}%${best.priced ? " · prices open" : " · prices not open yet"}` });
  }
  return out.sort((a, b) => b.score - a.score || a.kickoff.localeCompare(b.kickoff)).slice(0, limit);
}
export const CURATED_MARKETS = ["ASIAN_HANDICAP", "DOUBLE_CHANCE", "DRAW_NO_BET", "MATCH_WINNER", "OVER_UNDER", "BTTS"] as const;
export type CuratedRequest = {
  sourcePredictionId: string; marketType: (typeof CURATED_MARKETS)[number]; selection: unknown;
  odds: number; bookmakers: number; confidence: number; reasoning: string;
  metal: "SILVER" | "BRONZE"; confirm: true; idempotencyKey: string;
};
export function parseCuratedRequest(body: unknown): { ok: true; value: CuratedRequest } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "Bad request" };
  const b = body as Record<string, unknown>;
  if (b.confirm !== true) return { ok: false, error: "Explicit confirmation required" };
  if (typeof b.sourcePredictionId !== "string" || !b.sourcePredictionId) return { ok: false, error: "Pick a suggested game" };
  if (!(CURATED_MARKETS as readonly string[]).includes(String(b.marketType))) return { ok: false, error: "Choose a supported market" };
  if (!isValidSelection(b.marketType as MarketType, b.selection)) return { ok: false, error: "Selection/line is not valid for that market" };
  const odds = Number(b.odds), bookmakers = Number(b.bookmakers), confidence = Number(b.confidence);
  if (!Number.isFinite(odds) || odds < 1.15 || odds > 10) return { ok: false, error: "Real odds required (1.15-10.00). No odds, no paid pick." };
  if (!Number.isInteger(bookmakers) || bookmakers < 1) return { ok: false, error: "How many bookmakers quote it? At least 1." };
  if (!Number.isFinite(confidence) || confidence < 50 || confidence > 95) return { ok: false, error: "Confidence 50-95" };
  if (typeof b.reasoning !== "string" || b.reasoning.trim().length < 30) return { ok: false, error: "Give subscribers a real reason (30+ characters)" };
  if (b.metal !== "SILVER" && b.metal !== "BRONZE") return { ok: false, error: "Admin-curated picks are Silver or Bronze only" };
  if (b.metal === "SILVER" && (odds < 1.3 || confidence < 70 || bookmakers < 3)) return { ok: false, error: "Silver needs odds 1.30+, confidence 70+, 3+ bookmakers. Use Bronze otherwise." };
  if (typeof b.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{16,80}$/.test(b.idempotencyKey)) return { ok: false, error: "Bad idempotency key" };
  return { ok: true, value: { sourcePredictionId: b.sourcePredictionId, marketType: b.marketType as CuratedRequest["marketType"], selection: b.selection, odds, bookmakers, confidence, reasoning: b.reasoning.trim(), metal: b.metal, confirm: true, idempotencyKey: b.idempotencyKey } };
}
