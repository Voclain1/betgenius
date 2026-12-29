import type { CardPayload } from "@/lib/telegram/card";
import type { PaidMetal } from "@/lib/paidMetals";

/** Daily paid Telegram post: Gold/Silver/Bronze only (Voclain, 29 Dec 2026).
 * Platinum is Premium-exclusive and must never enter the shared
 * VIP+Premium channel. Thin day posts only what exists; zero = no post. */
export interface PaidDailyPick {
  metal: PaidMetal | null;
  match: string;
  pick: string;
  odds?: number | null;
  kickoff: Date;
}

const ORDER: Record<string, number> = { GOLD: 0, SILVER: 1, BRONZE: 2 };
const LABEL: Record<string, string> = {
  GOLD: "GOLD - best quality",
  SILVER: "SILVER - more games",
  BRONZE: "BRONZE - bigger risk",
};

export function buildPaidTelegramDaily(
  rows: readonly PaidDailyPick[],
  dateLabel: string,
  now: Date = new Date(),
): { card: CardPayload; caption: string; counts: Record<string, number> } | null {
  const seen = new Set<string>();
  const picks = rows
    .filter((r) => r.metal && r.metal in ORDER && r.kickoff.getTime() > now.getTime())
    .sort((a, b) => ORDER[a.metal!] - ORDER[b.metal!] || a.kickoff.getTime() - b.kickoff.getTime())
    .filter((r) => {
      const key = r.match.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 18);
  if (!picks.length) return null;
  const counts: Record<string, number> = {};
  for (const p of picks) counts[p.metal!] = (counts[p.metal!] ?? 0) + 1;
  const time = (d: Date) =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Lagos" }).format(d);
  return {
    counts,
    card: {
      template: "paid",
      dateLabel,
      picks: picks.map((p) => ({
        time: LABEL[p.metal!],
        match: `${time(p.kickoff)} ${p.match}`,
        pick: p.odds ? `${p.pick} @${p.odds.toFixed(2)}` : p.pick,
      })),
    },
    caption:
      `VIP picks for today - ${picks.length} pick${picks.length === 1 ? "" : "s"} ` +
      `(Gold ${counts.GOLD ?? 0} · Silver ${counts.SILVER ?? 0} · Bronze ${counts.BRONZE ?? 0}). ` +
      `Gold is our best quality, Silver more games, Bronze bigger risk. ` +
      `Premium members: your exclusive picks are not posted here - log in to your BetGenius dashboard to get them. ` +
      `Full reasoning on your dashboard. 18+. No pick is a guarantee. #BetGenius`,
  };
}
