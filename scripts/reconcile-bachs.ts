/**
 * Reconcile pending Bachs checkouts against Bachs itself.
 *
 *   npx tsx scripts/reconcile-bachs.ts                 DRY RUN: lists pending
 *   npx tsx scripts/reconcile-bachs.ts --apply <ref>   verify+apply ONE
 *
 * The dry run writes nothing. --apply goes through applyBachsCheckout, the
 * webhook's own path: it re-fetches the session from Bachs and refuses
 * anything that does not match the reserved intent exactly. It never grants
 * a reference twice and takes exactly one reference, so a mistaken
 * invocation can affect one customer at most.
 */
export {};

async function main() {
  const args = process.argv.slice(2);
  const applyIndex = args.indexOf("--apply");
  const { prisma } = await import("../src/lib/prisma");
  const { applyBachsCheckout, pendingBachsReferences } = await import("../src/lib/payments/bachs");

  if (applyIndex >= 0) {
    const reference = args[applyIndex + 1];
    if (!reference || reference.startsWith("--")) throw new Error("--apply needs exactly one reference");
    const result = await applyBachsCheckout(reference, "RECONCILE");
    console.log(JSON.stringify({ reference, outcome: result.outcome }));
    await prisma.$disconnect();
    return;
  }

  const pending = await pendingBachsReferences(50);
  console.log(`DRY RUN — nothing written. Pending Bachs checkouts: ${pending.length}`);
  for (const reference of pending) console.log(`  ${reference}`);
  if (pending.length) {
    console.log("\nTo verify one after checking it: npx tsx scripts/reconcile-bachs.ts --apply <reference>");
  }
  await prisma.$disconnect();
}

main().catch((error) => {
  console.error("reconcile-bachs failed:", error instanceof Error ? error.message.replace(/sk_(live|sandbox)_\w+/g, "sk_***") : error);
  process.exit(1);
});
