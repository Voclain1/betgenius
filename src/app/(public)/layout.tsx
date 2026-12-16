import { BackButton } from "@/components/BackButton";
import { PreviewDataBanner } from "@/components/PreviewDataBanner";
import { Nav } from "@/components/Nav";
import { SiteFooter } from "@/components/SiteFooter";
import { SitewidePromo } from "@/components/PromoBanners";
import { StickyPromoLazy } from "@/components/StickyPromoLazy";
import { InstallPrompt } from "@/components/InstallPrompt";
import { PushOnboarding } from "@/components/PushOnboarding";
import { GoogleOneTap } from "@/components/GoogleOneTap";
import { AppTabBar } from "@/components/AppTabBar";
import { Preloader } from "@/components/Preloader";
import { LiveScoresProvider } from "@/components/LiveScores";
import { TOP_BANNER_SLOT_ID } from "@/lib/topBanner";

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {/* The logo splash on a hard load. Public layout only, so /admin and
          /dashboard never get it; the pages it skips are in src/lib/preloader.ts. */}
      <Preloader />
      <PreviewDataBanner />
      <Nav />
      {/* The top banner's place: flush under the header, full width. Empty and
          zero height unless the page carries ads and mounts the top banner,
          which fills it (src/lib/topBanner.ts). */}
      <div id={TOP_BANNER_SLOT_ID} className="top-banner-slot" />
      {/* Top-left of the content column rather than in the nav bar: the back
          button belongs to the page you are on, not to the site chrome, and
          it reads that way sitting directly above the page heading. It shares
          the main padding box, so it lines up with the h1 below it.

          Renders nothing on root pages and above md, and it is the margin's
          owner (mb-3 lives on the button, not on a wrapper here), so on every
          page without a back button this contributes no element and no
          space — the heading sits exactly where it always did. */}
      <main className="mx-auto max-w-7xl px-4 py-6">
        <BackButton />
        {/* Live scores on tips (src/components/LiveScores.tsx): renders no
            element of its own, and polls only while a match on the page is
            in play. */}
        <LiveScoresProvider>{children}</LiveScoresProvider>
      </main>
      <SitewidePromo />
      <SiteFooter />
      <StickyPromoLazy />
      {/* The push onboarding prompt. Mounted here rather than in the root
          layout for the same reason as InstallPrompt below: /admin and
          /dashboard are separate trees, and an admin mid-review is not the
          audience for a first-visit ask. It renders nothing at all unless
          resolvePushOnboarding says otherwise, and it NEVER calls
          Notification.requestPermission() on mount - only its own button does. */}
      <PushOnboarding />
      {/* Google One Tap, for signed-out visitors only. Mounted on the PUBLIC
          layout so it covers the pages a new visitor actually arrives on, and
          nowhere near /admin or /dashboard — both of which are signed-in by
          definition. It renders no markup and loads nothing at all unless the
          visitor is eligible; /login and /register are excluded so it cannot
          fight the Google button already on them. */}
      <GoogleOneTap />
      {/* Bottom-anchored and fixed, so it overlays rather than displacing the
          footer. Mounted on the PUBLIC layout only — /admin and /dashboard are
          separate trees, and prompting a signed-in admin to install the tipping
          app is not the audience this is for. */}
      <InstallPrompt />
      {/* The installed app's primary navigation. Rendered unconditionally and
          hidden in a browser tab by CSS — see the note in the component and the
          app-shell section of globals.css. Mounted beside InstallPrompt on the
          PUBLIC layout only, matching it: /admin and /dashboard are separate
          trees with their own chrome. */}
      <AppTabBar />
    </>
  );
}
