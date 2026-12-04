/**
 * Live check of the Full matches page after a deploy (read-only).
 *   1. The deployed site serves the page and its API (not a 404), and the API
 *      refuses anyone who is not signed in as an admin.
 *   2. The page's data loads against production exactly as the route loads it,
 *      every group shows its published picks, and nothing on the page is also in
 *      the review queue.
 * Prints counts only: this repository is public, so no pick text is logged.
 *   REQUIRE_READ_ONLY=1 SITE_URL=https://www.betgenius.ng npx tsx scripts/check-full-matches-live.ts
 */
import { prisma } from "../src/lib/prisma";
import { loadFullMatchQueue } from "../src/lib/fullMatches";
import { loadReviewQueue } from "../src/lib/reviewQueue";
import { FREE_SINGLES_PER_MATCH } from "../src/lib/freeSingleCap";

const out = (section: string, data: object) => console.log(JSON.stringify({ section, ...data }));

async function http(site: string) {
  const get = async (path: string) => {
    const res = await fetch(site + path, { redirect: "manual", headers: { "user-agent": "betgenius-ci-check" } });
    return { path, status: res.status, location: res.headers.get("location")?.replace(site, "") ?? null };
  };
  const missing = await get("/admin/no-such-page-" + Date.now());
  const page = await get("/admin/full-matches");
  const api = await get("/api/admin/full-matches");
  const review = await get("/admin/review");
  out("http", { missing, page, api, review });
  const failures: string[] = [];
  if (page.status === 404) failures.push("/admin/full-matches is a 404: the page is not deployed");
  if (page.status >= 500) failures.push(`/admin/full-matches answered ${page.status}`);
  if (page.status !== review.status) failures.push(`/admin/full-matches answered ${page.status} where /admin/review answered ${review.status}`);
  if (api.status !== 403) failures.push(`/api/admin/full-matches answered ${api.status} to a signed-out request (expected 403)`);
  return failures;
}

async function data() {
  if (process.env.REQUIRE_READ_ONLY === "1") {
    const [r] = await prisma.$queryRawUnsafe<{ transaction_read_only: string }[]>("SHOW transaction_read_only");
    if (r?.transaction_read_only !== "on") throw new Error("refusing: session is not read-only");
  }
  const started = Date.now();
  const groups = await loadFullMatchQueue(new Date());
  const ms = Date.now() - started;
  const queue = await loadReviewQueue(new Date());
  const waitingIds = new Set(groups.flatMap((g) => g.waiting.map((w) => w.id)));
  const inQueue = [...queue.ready, ...queue.attention].filter((i) => waitingIds.has(i.id)).length;
  const publishedPerGroup = groups.map((g) => g.published.length);
  out("data", {
    matches: groups.length, waiting: waitingIds.size, loadMs: ms,
    publishedPerGroup: Object.fromEntries([...new Set(publishedPerGroup)].map((n) => [n, publishedPerGroup.filter((x) => x === n).length])),
    waitingWithProblems: groups.reduce((n, g) => n + g.waiting.filter((w) => w.problems.length).length, 0),
    reviewQueue: { ready: queue.ready.length, attention: queue.attention.length, waitingOnFullMatchesCount: queue.waitingOnFullMatches },
    alsoInReviewQueue: inQueue,
  });
  const failures: string[] = [];
  if (groups.some((g) => g.published.length < FREE_SINGLES_PER_MATCH)) failures.push("a group shows fewer than two published picks");
  if (groups.some((g) => !g.waiting.length)) failures.push("a group has nothing waiting");
  if (inQueue) failures.push(`${inQueue} waiting pick(s) also appear in the review queue`);
  if (queue.waitingOnFullMatches !== waitingIds.size) failures.push(`review queue counts ${queue.waitingOnFullMatches} on full matches; the page shows ${waitingIds.size}`);
  return failures;
}

async function main() {
  const site = (process.env.SITE_URL ?? "https://www.betgenius.ng").replace(/\/$/, "");
  const failures = [...(await http(site)), ...(await data())];
  if (failures.length) { failures.forEach((f) => console.error("FAIL: " + f)); process.exit(1); }
  console.log("PASS: Full matches page is deployed, guarded, and loads production data consistently with the review queue");
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
