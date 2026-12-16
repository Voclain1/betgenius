"use client";

import dynamic from "next/dynamic";

// Lazy: the sticky bar must not add first-load JS to every public page
// (performance budgets in scripts/perf-budgets.json).
const StickyPromo = dynamic(() => import("@/components/StickyPromo"), { ssr: false });

export function StickyPromoLazy() {
  return <StickyPromo />;
}
