import Link from "next/link";
import { CookieSettingsLink } from "@/components/CookieConsent";
import { TELEGRAM_CHANNEL_HANDLE, TELEGRAM_CHANNEL_URL } from "@/lib/telegram";

const groups = [
  { title: "Company", links: [["Get the app", "/app"], ["About", "/about"], ["Booking codes", "/booking-codes"], ["Guides", "/guides"], ["Contact", "/contact"], ["Methodology", "/methodology"], ["Editorial Policy", "/editorial-policy"]] },
  { title: "Legal", links: [["Privacy Policy", "/privacy-policy"], ["Terms of Use", "/terms"], ["Cookie Policy", "/cookie-policy"], ["Betting Disclaimer", "/betting-disclaimer"], ["Affiliate Disclosure", "/affiliate-disclosure"]] },
  { title: "Responsible betting", links: [["Responsible Gambling", "/responsible-gambling"], ["Odds Calculator", "/odds-calculator"], ["Track Record", "/track-record"], ["Pricing", "/pricing"]] },
] as const;

export function SiteFooter() {
  return (
    <footer className="brand-surface mt-10 border-t border-brand-border bg-brand-card/40">
      <div className="mx-auto max-w-7xl px-4 py-10">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-[1.3fr,1fr,1fr,1fr]">
          <div>
            <Link href="/" prefetch={false} className="text-xl font-bold tracking-tight"><span className="text-brand">Bet</span>Genius</Link>
            {/* Positioning copy, addressed to a first-time visitor deciding
                whether this site is worth reading. Someone who installed the
                app has already made that decision, so in app context this is
                the one piece of footer chrome that is purely web-oriented.
                The link columns and the 18+ line below are NOT marked: the
                legal, responsible-gambling and affiliate links are compliance
                surface, and hiding those in a betting app is not a
                presentation decision to make quietly. */}
            <p data-web-only className="mt-3 max-w-xs text-sm leading-6 text-gray-400">Football predictions, match analysis and statistics designed to help readers assess the evidence—not promise an outcome.</p>
            <a href={TELEGRAM_CHANNEL_URL} target="_blank" rel="noopener noreferrer" className="btn mt-4 justify-center bg-[#229ED9] px-4 py-2.5 text-sm font-bold text-white hover:opacity-90">
              ✈ Join {TELEGRAM_CHANNEL_HANDLE} on Telegram
            </a>
            <p className="mt-2 text-xs text-gray-500">Daily picks and results, straight to your phone.</p>
          </div>
          {groups.map((group) => (
            <nav key={group.title} aria-label={group.title}>
              <h2 className="text-sm font-semibold text-gray-100">{group.title}</h2>
              <ul className="mt-3 space-y-2">
                {group.links.map(([label, href]) => <li key={href} data-web-only={href === "/app" ? true : undefined}><Link href={href} prefetch={false} className="text-sm text-gray-400 hover:text-brand">{label}</Link></li>)}
                {group.title === "Legal" && <li><CookieSettingsLink /></li>}
              </ul>
            </nav>
          ))}
        </div>
        <div className="mt-8 border-t border-brand-border pt-6 text-xs leading-5 text-gray-500">
          <p><strong className="text-gray-300">18+ only.</strong> Gamble responsibly. BetGenius content is informational, outcomes remain uncertain, and no prediction guarantees winnings. Never stake money you cannot afford to lose.</p>
          <p className="mt-3">© {new Date().getFullYear()} BetGenius. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
}
