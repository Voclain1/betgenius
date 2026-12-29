import Link from "next/link";

/** Logged-out Banker: free account unlocks it (Voclain, 29 Dec 2026). */
export function BankerFreeUnlockBanner() {
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-emerald-400/30 bg-[#06351b] px-4 py-3 text-white">
      <p className="text-sm font-black sm:text-base">🔒 Free account unlocks Banker tips.</p>
      <Link href="/register?callbackUrl=/predictions/banker" className="rounded-lg bg-[#00c853] px-4 py-2 text-sm font-black text-black hover:bg-[#00e676]">Sign up free</Link>
      <Link href="/login?callbackUrl=/predictions/banker" className="text-sm font-bold text-white/85 underline underline-offset-4 hover:text-white">Log in</Link>
    </section>
  );
}
