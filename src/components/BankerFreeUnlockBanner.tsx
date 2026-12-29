import Link from "next/link";

/**
 * Logged-out Banker gate explainer (Voclain, 29 Dec 2026): Banker stays
 * behind a free account, so say so plainly at the top of the page —
 * visitors must not have to guess why the picks are locked or whether
 * unlocking costs money.
 */
export function BankerFreeUnlockBanner() {
  return (
    <section
      aria-labelledby="banker-free-unlock-heading"
      className="rounded-2xl border border-emerald-400/30 bg-[#06351b] p-5 text-white sm:p-6"
    >
      <p className="text-xs font-black uppercase tracking-[0.18em] text-emerald-300">
        🔒 Banker tips are locked
      </p>
      <h2 id="banker-free-unlock-heading" className="mt-2 text-xl font-black sm:text-2xl">
        Create a free account to unlock today&apos;s Banker tips
      </h2>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-white/80">
        Banker picks and their booking codes are for registered members only — but
        registration is <strong className="text-white">completely free</strong>. No payment,
        no card. Create your account and you&apos;ll come straight back here with the
        tips unlocked.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Link
          href="/register?callbackUrl=/predictions/banker"
          className="inline-flex items-center rounded-xl bg-[#00c853] px-5 py-2.5 text-sm font-black text-black transition hover:bg-[#00e676]"
        >
          Create free account
        </Link>
        <Link
          href="/login?callbackUrl=/predictions/banker"
          className="inline-flex items-center rounded-xl border border-white/30 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-white/10"
        >
          I already have an account
        </Link>
      </div>
    </section>
  );
}
