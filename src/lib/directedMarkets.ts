/**
 * The markets an administrator can order a rewrite onto ("write it as Over 1.5",
 * "make it the home win"). Shared by the screen (the dropdown) and the server
 * (validation), so the two can never disagree about what is allowed.
 *
 * An ordered market is enforced in code after the model answers, not just
 * requested in the prompt: see rewritePrediction.
 */
import { deriveMarketAndPick, isValidSelection, type MarketType, type Selection } from "@/lib/markets";

export type DirectedMarket = { marketType: MarketType; selection: Selection };
export type DirectedOption = DirectedMarket & { id: string; label: string; group: string };

export const directedId = (m: { marketType: string; selection: unknown }) => `${m.marketType}:${JSON.stringify(m.selection)}`;

export function directedOptions(home: string, away: string): DirectedOption[] {
  const raw: Array<{ group: string; marketType: MarketType; selection: Selection }> = [];
  const add = (group: string, marketType: MarketType, selection: Selection) => raw.push({ group, marketType, selection });
  for (const value of ["HOME", "DRAW", "AWAY"] as const) add("Match result", "MATCH_WINNER", { value });
  for (const value of ["HOME_OR_DRAW", "AWAY_OR_DRAW", "HOME_OR_AWAY"] as const) add("Double chance", "DOUBLE_CHANCE", { value });
  for (const value of ["HOME", "AWAY"] as const) add("Draw no bet", "DRAW_NO_BET", { value });
  for (const value of ["HOME", "AWAY"] as const) add("Win either half", "WIN_EITHER_HALF", { value });
  for (const line of [0.5, 1.5, 2.5, 3.5, 4.5]) for (const direction of ["OVER", "UNDER"] as const) add("Match goals", "OVER_UNDER", { line, direction });
  for (const value of ["YES", "NO"] as const) add("Both teams to score", "BTTS", { value });
  for (const side of ["HOME", "AWAY"] as const) {
    for (const line of [0.5, 1.5]) add("Team goals", "TEAM_TOTAL", { side, line, direction: "OVER" });
    for (const line of [1.5, 2.5]) add("Team goals", "TEAM_TOTAL", { side, line, direction: "UNDER" });
  }
  return raw.map((o) => {
    const { market, pick } = deriveMarketAndPick(o.marketType, o.selection, home, away);
    return { ...o, id: directedId(o), label: `${market}: ${pick}` };
  });
}

/** Whether a client-supplied market is one the server will accept. */
export function validDirectedMarket(m: { marketType: string; selection: unknown }): m is DirectedMarket {
  return isValidSelection(m.marketType as MarketType, m.selection) && directedOptions("Home", "Away").some((o) => o.id === directedId(m));
}

/** Whether a drafted pick is exactly the ordered market. */
export const sameDirectedMarket = (a: { marketType: string; selection: unknown }, b: { marketType: string; selection: unknown }) => directedId(a) === directedId(b);

/** The marker stored on the generation job so the publish check knows an administrator ordered this market. */
export function isAdminDirected(jobPrompt: string | null | undefined): boolean {
  if (!jobPrompt) return false;
  try { return typeof JSON.parse(jobPrompt)?.directedMarket === "object"; } catch { return false; }
}
