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

/** A key-order-independent id: the model may return {"direction","line","side"} in any order. */
const canonicalId = (m: { marketType: string; selection: unknown }) => {
  const sel = m.selection && typeof m.selection === "object" ? Object.fromEntries(Object.entries(m.selection as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : m.selection;
  return `${m.marketType}:${JSON.stringify(sel)}`;
};

/** Whether a drafted pick is exactly the ordered market. */
export const sameDirectedMarket = (a: { marketType: string; selection: unknown }, b: { marketType: string; selection: unknown }) => canonicalId(a) === canonicalId(b);

// ── Markets named in an administrator's own words ─────────────────────────────
//
// "Manchester City to win or Manchester City to win either half or Manchester
// City to score two goals" names three markets. Each is read here so the
// rewrite can be held to them in code: the new pick must be one of the named
// markets, never a double chance or draw no bet the administrator did not ask
// for. Only patterns that map onto a market we can settle are read; anything
// else in the note still reaches the model as an order, unenforced.

const GENERIC_WORDS = new Set(["real", "club", "city", "united", "sporting", "athletic", "atletico", "athletico", "deportivo", "fc", "cf", "afc", "sc", "ac", "the", "de", "la", "le", "and", "town", "rovers", "wanderers"]);
const NEGATION = /\b(?:not|no|don'?t|do\s+not|never|avoid|instead\s+of|rather\s+than|except|without)\b[^.;]{0,25}$/i;
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The ways a note may name a team: full name, without club initials, "Man City", a distinctive word, "home"/"away". */
export function teamAliases(name: string, other: string, side: "HOME" | "AWAY"): string[] {
  const out = new Set<string>([name]);
  const bare = name.replace(/\b(?:FC|CF|AFC|SC|AC|SV|BSC|SSC|AS)\b\.?/g, "").replace(/\s+/g, " ").trim();
  if (bare) out.add(bare);
  if (/^Manchester\s/i.test(bare)) { const rest = bare.replace(/^Manchester\s+/i, ""); out.add(`Man ${rest}`); if (!other.toLowerCase().split(/\s+/).includes(rest.toLowerCase())) out.add(rest); if (/united/i.test(rest)) out.add("Man Utd"); }
  const otherWords = new Set(other.toLowerCase().split(/\s+/));
  for (const w of bare.split(/\s+/)) if (w.length >= 4 && !GENERIC_WORDS.has(w.toLowerCase()) && !otherWords.has(w.toLowerCase())) out.add(w);
  out.add(side === "HOME" ? "the home side" : "the away side");
  out.add(side === "HOME" ? "home team" : "away team");
  return [...out].sort((a, b) => b.length - a.length);
}

/**
 * Every settleable market a note names, in the order written. A named market
 * preceded by "not", "instead of", "rather than" etc. is skipped.
 */
export function parseNamedMarkets(note: string, home: string, away: string): DirectedMarket[] {
  let text = ` ${note.replace(/\s+/g, " ")} `;
  const found: Array<{ at: number; m: DirectedMarket }> = [];
  const take = (re: RegExp, build: (m: RegExpExecArray) => DirectedMarket | null) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const market = NEGATION.test(text.slice(Math.max(0, m.index - 40), m.index)) ? null : build(m);
      if (market && isValidSelection(market.marketType, market.selection)) found.push({ at: m.index, m: market });
      text = text.slice(0, m.index) + " ".repeat(m[0].length) + text.slice(m.index + m[0].length);
      re.lastIndex = m.index + m[0].length;
    }
  };
  const sides = [["HOME", teamAliases(home, away, "HOME")], ["AWAY", teamAliases(away, home, "AWAY")]] as const;
  const T = (aliases: readonly string[]) => `(?:${aliases.map(esc).join("|")})`;
  const COUNT_15 = String.raw`(?:two|2|2\+|twice|two\s+or\s+more|2\s+or\s+more|at\s+least\s+(?:two|2)|over\s+1\.5|multiple|more\s+than\s+(?:one|1))`;
  const COUNT_05 = String.raw`(?:one|1|once|at\s+least\s+(?:one|once|1)|over\s+0\.5|a\s+goal|in\s+the\s+match)`;
  // Longest, most specific phrases first; each match is blanked so "to win" inside "to win either half" is not read twice.
  for (const [side, aliases] of sides) {
    const t = T(aliases);
    take(new RegExp(String.raw`${t}\s+(?:to\s+)?win\s+either\s+half|win\s+either\s+half\s*[:\-–(]?\s*${t}`, "gi"), () => ({ marketType: "WIN_EITHER_HALF", selection: { value: side } }));
    take(new RegExp(String.raw`${t}\s*\(?\s*(?:draw\s+no\s+bet|dnb)\b|\b(?:draw\s+no\s+bet|dnb)\s*[:\-–(]?\s*${t}`, "gi"), () => ({ marketType: "DRAW_NO_BET", selection: { value: side } }));
    take(new RegExp(String.raw`${t}\s+(?:(?:to\s+)?win\s+)?or\s+(?:a\s+|the\s+)?draw\b|\b${side === "HOME" ? "home" : "away"}\s+win\s+or\s+(?:a\s+|the\s+)?draw\b|\b(?:a\s+|the\s+)?draw\s+or\s+${t}|double\s+chance\s*[:\-–(]?\s*${t}`, "gi"), () => ({ marketType: "DOUBLE_CHANCE", selection: { value: side === "HOME" ? "HOME_OR_DRAW" : "AWAY_OR_DRAW" } }));
    take(new RegExp(String.raw`${t}\s+(?:to\s+)?score\s+${COUNT_15}(?:\s+goals?)?|${t}\s+(?:team\s+)?(?:goals?\s+)?over\s+1\.5(?:\s+(?:team\s+)?goals?)?`, "gi"), () => ({ marketType: "TEAM_TOTAL", selection: { side, line: 1.5, direction: "OVER" } }));
    take(new RegExp(String.raw`${t}\s+(?:to\s+)?score\s+${COUNT_05}(?:\s+goals?)?|${t}\s+(?:team\s+)?(?:goals?\s+)?over\s+0\.5(?:\s+(?:team\s+)?goals?)?|${t}\s+to\s+score\b`, "gi"), () => ({ marketType: "TEAM_TOTAL", selection: { side, line: 0.5, direction: "OVER" } }));
  }
  take(new RegExp(String.raw`${T(sides[0][1])}\s+or\s+${T(sides[1][1])}(?:\s+to\s+win)?|${T(sides[1][1])}\s+or\s+${T(sides[0][1])}(?:\s+to\s+win)?|\b(?:either\s+(?:team|side)\s+to\s+win|no\s+draw)\b`, "gi"), () => ({ marketType: "DOUBLE_CHANCE", selection: { value: "HOME_OR_AWAY" } }));
  for (const [side, aliases] of sides) {
    const t = T(aliases);
    take(new RegExp(String.raw`(?:\bback(?:ing)?\s+)?${t}\s+(?:to\s+)?(?:win|victory)\b|\b(?:home|away)\s+win\b`.replace(String.raw`\b(?:home|away)`, side === "HOME" ? String.raw`\bhome` : String.raw`\baway`), "gi"), () => ({ marketType: "MATCH_WINNER", selection: { value: side } }));
  }
  take(/\b(?:btts|both\s+teams\s+to\s+score)(?:\s*[:\-–]?\s*(yes|no))?\b|\bboth\s+teams\s+not\s+to\s+score\b/gi,
    (m) => ({ marketType: "BTTS", selection: { value: /not\s+to\s+score/i.test(m[0]) || /^no$/i.test(m[1] ?? "") ? "NO" : "YES" } }));
  take(/\b(over|under)\s+([0-4])\.5(?:\s+(?:total\s+|match\s+)?goals)?\b/gi,
    (m) => ({ marketType: "OVER_UNDER", selection: { line: Number(m[2]) + 0.5, direction: m[1].toUpperCase() as "OVER" | "UNDER" } }));
  take(/\b(?:the\s+)?draw\b(?!\s+no\s+bet)/gi, () => ({ marketType: "MATCH_WINNER", selection: { value: "DRAW" } }));
  const seen = new Set<string>();
  return found.sort((a, b) => a.at - b.at).map((f) => f.m).filter((m) => { const id = canonicalId(m); if (seen.has(id)) return false; seen.add(id); return true; });
}

/** The marker stored on the generation job so the publish check knows an administrator ordered this market. */
export function isAdminDirected(jobPrompt: string | null | undefined): boolean {
  if (!jobPrompt) return false;
  try { return typeof JSON.parse(jobPrompt)?.directedMarket === "object"; } catch { return false; }
}
