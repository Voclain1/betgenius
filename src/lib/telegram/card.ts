import sharp from "sharp";

/** Daily-post card graphics, rendered server-side from the approved payload. */
export type CardTemplate = "genius" | "goals" | "best" | "banker";
export interface CardPick { time: string; match: string; pick: string }
export interface CardPayload {
  template: CardTemplate;
  dateLabel: string;
  picks: CardPick[];
}

const THEMES: Record<CardTemplate, { bg: string; accent: string; kicker: string; title: string; footer: string }> = {
  genius: { bg: "#071a10", accent: "#00c853", kicker: "GENIUS TIPS", title: "Today's Genius Card", footer: "Full card: betgenius.ng/predictions/genius" },
  goals: { bg: "#0a162c", accent: "#38bdf8", kicker: "GOALS CARD", title: "Goals, Goals, Goals", footer: "Full card: betgenius.ng/predictions/goals" },
  best: { bg: "#1a0a2c", accent: "#a855f7", kicker: "BEST OF THE DAY", title: "Straight · DC · Over/Under", footer: "All picks: betgenius.ng/predictions/today" },
  banker: { bg: "#181204", accent: "#f5c518", kicker: "BANKER TEASER", title: "One Banker. Free.", footer: "Full Banker card free with an account" },
};

function esc(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function clip(s: string, n: number) { return s.length > n ? s.slice(0, n - 1) + "…" : s; }

export function renderCardSvg(card: CardPayload): string {
  const t = THEMES[card.template];
  const picks = card.picks.slice(0, 8);
  const rowH = picks.length > 5 ? 104 : 128;
  const rows = picks.map((p, i) => {
    const y = 560 + i * rowH;
    return `<rect x="64" y="${y}" width="952" height="${rowH - 20}" rx="24" fill="#ffffff" fill-opacity="0.07"/>
<text x="96" y="${y + 42}" font-family="DejaVu Sans" font-size="30" font-weight="bold" fill="${t.accent}">${esc(p.time)}</text>
<text x="96" y="${y + rowH - 38}" font-family="DejaVu Sans" font-size="35" font-weight="bold" fill="#f5f8f5">${esc(clip(p.match, 34))}</text>
<text x="984" y="${y + rowH - 38}" text-anchor="end" font-family="DejaVu Sans" font-size="32" font-weight="bold" fill="${t.accent}">${esc(clip(p.pick, 22))}</text>`;
  }).join("\n");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">
<rect width="1080" height="1350" fill="${t.bg}"/>
<circle cx="980" cy="60" r="260" fill="${t.accent}"/>
<circle cx="980" cy="60" r="228" fill="none" stroke="${t.bg}" stroke-width="6"/>
<text x="64" y="118" font-family="DejaVu Sans" font-size="54" font-weight="bold" fill="#f5f8f5">BetGenius</text>
<text x="64" y="166" font-family="DejaVu Sans" font-size="30" fill="#becdbf">betgenius.ng · @betgenius_ng</text>
<rect x="64" y="220" width="${t.kicker.length * 21 + 64}" height="72" rx="36" fill="${t.accent}"/>
<text x="96" y="268" font-family="DejaVu Sans" font-size="32" font-weight="bold" fill="#0a120c">${t.kicker}</text>
<text x="64" y="404" font-family="DejaVu Sans" font-size="72" font-weight="bold" fill="#f5f8f5">${esc(t.title)}</text>
<text x="64" y="462" font-family="DejaVu Sans" font-size="34" fill="#becdbf">${esc(card.dateLabel)} · Nigerian time</text>
${rows}
<rect x="64" y="1180" width="952" height="106" rx="28" fill="${t.accent}"/>
<text x="540" y="1246" text-anchor="middle" font-family="DejaVu Sans" font-size="37" font-weight="bold" fill="#0a120c">${esc(t.footer)}</text>
</svg>`;
}

export async function renderCardPng(card: CardPayload): Promise<Buffer> {
  return sharp(Buffer.from(renderCardSvg(card))).png().toBuffer();
}

/** Channel profile photo: brand mark on brand green, 1080x1080. */
export async function renderLogoPng(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080" viewBox="0 0 1080 1080">
<rect width="1080" height="1080" fill="#071a10"/>
<circle cx="540" cy="470" r="300" fill="#00c853"/>
<text x="540" y="585" text-anchor="middle" font-family="DejaVu Sans" font-size="300" font-weight="bold" fill="#071a10">B</text>
<text x="540" y="920" text-anchor="middle" font-family="DejaVu Sans" font-size="92" font-weight="bold" fill="#f5f8f5">BetGenius</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
