/**
 * R1 backend — preferences and follows, database integration checks.
 *
 * Drives the REAL route handlers (/api/preferences, /api/follows) against an
 * ISOLATED database (assertIntegrationDatabase refuses anything else), with
 * only the session lookup stubbed. Covers:
 *
 *   - omitted fields stay untouched; explicit empty lists clear
 *   - onboarding complete / skip, repeated writes, no-op writes
 *   - stale edits: two tabs, the optional `expected` guard, concurrent saves
 *   - unknown ids rejected; canonical keys and labels stored
 *   - legacy follows (non-canonical key, unresolvable id, renamed category,
 *     non-numeric key) stay removable
 *   - private, no-store on every follow response, errors included; auth,
 *     origin and rate-limit order unchanged
 *
 * Run: npm run preflight:integration  (or directly with the integration env)
 */
export {};

import { assertIntegrationDatabase } from "./lib/dbSafety";
const react = require("react");
react.cache = (fn: any) => fn;

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? ` — ${detail}` : ""}`);
}
const eq = (label: string, a: unknown, b: unknown) => check(label, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

const TAG = `it-r1-${Date.now()}`;
const TEAM_A = 9_920_001;
const TEAM_B = 9_920_002;
const TEAM_C = 9_920_003;
const TEAM_UNKNOWN = 9_929_999;
const LEAGUE = 39;
const LEAGUE_UNKNOWN = 9_999_999;
const HOST = "www.betgenius.ng";

async function main() {
  await assertIntegrationDatabase();

  // The only stub: who is signed in. Everything else is the production code path.
  let sessionUserId: string | null = null;
  // `next-auth` re-exports this through a getter, so the writable source is patched.
  const nextAuth = require("next-auth/next");
  nextAuth.getServerSession = async () => (sessionUserId ? { user: { id: sessionUserId } } : null);

  const { NextRequest } = await import("next/server");
  const { prisma } = await import("../src/lib/prisma");
  const data = await import("../src/lib/personalizationData");
  const prefRoute = await import("../src/app/api/preferences/route");
  const followRoute = await import("../src/app/api/follows/route");

  const userIds: string[] = [];
  const predictionIds: string[] = [];

  const req = (path: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new NextRequest(`https://${HOST}${path}`, {
      method,
      headers: { host: HOST, origin: `https://${HOST}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  const call = async (as: string | null, handler: (r: any) => Promise<Response>, path: string, method: string, body?: unknown, headers?: Record<string, string>) => {
    sessionUserId = as;
    const res = await handler(req(path, method, body, headers));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, headers: res.headers };
  };
  const putPref = (as: string | null, body: unknown, headers?: Record<string, string>) => call(as, prefRoute.PUT, "/api/preferences", "PUT", body, headers);
  const getPref = async (as: string) => (await call(as, prefRoute.GET, "/api/preferences", "GET")).json.preferences;
  const follow = (as: string | null, body: unknown, headers?: Record<string, string>) => call(as, followRoute.POST, "/api/follows", "POST", body, headers);
  const unfollow = (as: string | null, body: unknown, headers?: Record<string, string>) => call(as, followRoute.DELETE, "/api/follows", "DELETE", body, headers);
  const rows = (userId: string, targetType?: string) => prisma.userFollow.findMany({ where: { userId, ...(targetType ? { targetType } : {}) }, orderBy: { createdAt: "asc" } });
  const ids = (list: { id: number }[]) => list.map((x) => x.id).sort((a, b) => a - b);
  const isPrivate = (h: Headers) => h.get("cache-control") === "private, no-store";

  try {
    const mkUser = async (suffix: string) => {
      const u = await prisma.user.create({ data: { email: `${TAG}-${suffix}@example.invalid`, subscription: { create: { tier: "FREE", status: "ACTIVE" } } } });
      userIds.push(u.id);
      return u.id;
    };
    const author = await mkUser("author");
    const mkPrediction = async (home: number, away: number, status = "PUBLISHED") => {
      const p = await prisma.prediction.create({
        data: {
          category: "TODAY",
          categories: { create: [{ category: "TODAY" }] },
          status,
          leagueApiId: LEAGUE,
          leagueName: "Premier League",
          homeTeam: `${TAG} Home ${home}`,
          awayTeam: `${TAG} Away ${away}`,
          homeTeamApiId: home,
          awayTeamApiId: away,
          kickoff: new Date(Date.now() + 86_400_000),
          marketType: "MATCH_WINNER",
          selection: { value: "HOME" },
          market: "Match Winner",
          pick: "Home Win",
          confidence: 70,
          reasoning: "Integration fixture.",
          authorId: author,
          publishedAt: status === "PUBLISHED" ? new Date() : null,
        },
      });
      predictionIds.push(p.id);
      return p;
    };
    const pub = await mkPrediction(TEAM_A, TEAM_B);
    await mkPrediction(TEAM_C, TEAM_C + 10);
    const draft = await mkPrediction(TEAM_C + 20, TEAM_C + 21, "DRAFT");

    // ------------------------------------------------------------------
    console.log("preferences: omitted fields stay untouched");
    const u1 = await mkUser("u1");
    let r = await putPref(u1, { teamIds: [TEAM_A, TEAM_B], leagueIds: [LEAGUE], preferredMarkets: ["BTTS"], timezone: "Europe/London" });
    eq("seed: 200", [r.status, r.json?.error], [200, undefined]);
    r = await putPref(u1, { timezone: "Africa/Lagos" });
    eq("timezone only: teams, leagues, markets intact", [ids(r.json.preferences.teams), ids(r.json.preferences.leagues), r.json.preferences.preferredMarkets, r.json.preferences.timezone], [[TEAM_A, TEAM_B], [LEAGUE], ["BTTS"], "Africa/Lagos"]);
    r = await putPref(u1, { preferredMarkets: ["OVER_UNDER"] });
    eq("markets only: teams, leagues, timezone intact", [ids(r.json.preferences.teams), ids(r.json.preferences.leagues), r.json.preferences.timezone], [[TEAM_A, TEAM_B], [LEAGUE], "Africa/Lagos"]);
    r = await putPref(u1, { teamIds: [TEAM_A] });
    eq("teams only: leagues, markets, timezone intact", [ids(r.json.preferences.leagues), r.json.preferences.preferredMarkets, r.json.preferences.timezone], [[LEAGUE], ["OVER_UNDER"], "Africa/Lagos"]);

    // With connection_limit=1 the team/competition lookups must run on the transaction's own
    // connection; run through a global client they would wait on the one the transaction holds.
    const uAdd = await mkUser("uadd");
    r = await putPref(uAdd, { teamIds: [TEAM_C], leagueIds: [LEAGUE] });
    eq("adding a valid team and competition succeeds (lookups on the transaction client)", [r.status, ids(r.json.preferences.teams), ids(r.json.preferences.leagues)], [200, [TEAM_C], [LEAGUE]]);
    r = await putPref(uAdd, { teamIds: [TEAM_C, TEAM_A], leagueIds: [LEAGUE, 140], expected: { teamIds: [TEAM_C], leagueIds: [LEAGUE] } });
    eq("adding more with expected succeeds", [r.status, ids(r.json.preferences.teams), ids(r.json.preferences.leagues)], [200, [TEAM_A, TEAM_C], [39, 140]]);

    console.log("preferences: explicit empty lists clear only their own list");
    r = await putPref(u1, { teamIds: [] });
    eq("teamIds [] clears teams, keeps the rest", [ids(r.json.preferences.teams), ids(r.json.preferences.leagues), r.json.preferences.preferredMarkets], [[], [LEAGUE], ["OVER_UNDER"]]);
    r = await putPref(u1, { preferredMarkets: [] });
    eq("preferredMarkets [] clears markets, keeps leagues", [r.json.preferences.preferredMarkets, ids(r.json.preferences.leagues)], [[], [LEAGUE]]);
    r = await putPref(u1, { leagueIds: [] });
    eq("leagueIds [] clears leagues", ids(r.json.preferences.leagues), []);
    eq("no follow rows left", (await rows(u1)).length, 0);

    console.log("preferences: no-op writes create nothing");
    const u2 = await mkUser("u2");
    r = await putPref(u2, {});
    eq("PUT {} → 200 with defaults", [r.status, r.json.preferences.hasPreferenceRow], [200, false]);
    r = await putPref(u2, { expected: { teamIds: [] } });
    eq("PUT {expected only} → 200, still no row", [r.status, r.json.preferences.hasPreferenceRow], [200, false]);
    eq("no UserPreference row exists", await prisma.userPreference.count({ where: { userId: u2 } }), 0);

    console.log("preferences: onboarding complete / skip / repeats");
    const u3 = await mkUser("u3");
    await putPref(u3, { teamIds: [TEAM_A], leagueIds: [LEAGUE], preferredMarkets: ["BTTS"] });
    r = await putPref(u3, { onboarding: "complete" });
    const done1 = new Date(r.json.preferences.onboardingCompletedAt).getTime();
    eq("complete alone: lists and markets untouched", [ids(r.json.preferences.teams), ids(r.json.preferences.leagues), r.json.preferences.preferredMarkets], [[TEAM_A], [LEAGUE], ["BTTS"]]);
    check("complete alone: completion recorded", Number.isFinite(done1));
    await new Promise((res) => setTimeout(res, 15));
    r = await putPref(u3, { onboarding: "complete" });
    eq("repeated complete keeps the first timestamp", new Date(r.json.preferences.onboardingCompletedAt).getTime(), done1);
    r = await putPref(u3, { onboarding: "skip" });
    eq("skip after complete changes nothing", [r.json.preferences.onboardingSkippedAt, new Date(r.json.preferences.onboardingCompletedAt).getTime()], [null, done1]);

    const u4 = await mkUser("u4");
    r = await putPref(u4, { onboarding: "skip" });
    const skip1 = new Date(r.json.preferences.onboardingSkippedAt).getTime();
    eq("skip alone: row created, nothing followed, not completed", [r.json.preferences.hasPreferenceRow, r.json.preferences.teams, r.json.preferences.onboardingCompletedAt], [true, [], null]);
    await new Promise((res) => setTimeout(res, 15));
    r = await putPref(u4, { onboarding: "skip" });
    eq("repeated skip keeps the first timestamp", new Date(r.json.preferences.onboardingSkippedAt).getTime(), skip1);
    r = await putPref(u4, { onboarding: "complete", teamIds: [TEAM_B] });
    eq("complete after skip: completed, skip history kept, teams saved", [!!r.json.preferences.onboardingCompletedAt, new Date(r.json.preferences.onboardingSkippedAt).getTime(), ids(r.json.preferences.teams)], [true, skip1, [TEAM_B]]);

    console.log("preferences: repeated identical writes are idempotent");
    const u5 = await mkUser("u5");
    await putPref(u5, { teamIds: [TEAM_A, TEAM_B], leagueIds: [LEAGUE] });
    const before = await rows(u5);
    await putPref(u5, { teamIds: [TEAM_B, TEAM_A, TEAM_A], leagueIds: [LEAGUE] });
    const after = await rows(u5);
    eq("same rows, same ids, same createdAt", after.map((x) => [x.id, x.createdAt.toISOString()]), before.map((x) => [x.id, x.createdAt.toISOString()]));

    console.log("preferences: unknown ids");
    r = await putPref(u5, { teamIds: [TEAM_A, TEAM_UNKNOWN] });
    eq("unknown team → 400, nothing changed", [r.status, ids((await getPref(u5)).teams)], [400, [TEAM_A, TEAM_B]]);
    r = await putPref(u5, { leagueIds: [LEAGUE, LEAGUE_UNKNOWN] });
    eq("unknown competition → 400, nothing changed", [r.status, ids((await getPref(u5)).leagues)], [400, [LEAGUE]]);
    r = await putPref(u5, { teamIds: [TEAM_A], timezone: "Not/AZone" });
    eq("invalid timezone → 400, teams unchanged", [r.status, ids((await getPref(u5)).teams)], [400, [TEAM_A, TEAM_B]]);
    r = await putPref(u5, { teamIds: null });
    eq("null list is rejected, not treated as a clear", [r.status, ids((await getPref(u5)).teams)], [400, [TEAM_A, TEAM_B]]);

    console.log("preferences: legacy follows");
    const u6 = await mkUser("u6");
    await prisma.userFollow.createMany({
      data: [
        { userId: u6, targetType: "TEAM", targetKey: `0${TEAM_A}`, label: "Legacy padded" },
        { userId: u6, targetType: "TEAM", targetKey: "8880001", label: "Gone FC" },
        { userId: u6, targetType: "TEAM", targetKey: "not-an-id" },
        { userId: u6, targetType: "CATEGORY", targetKey: "RENAMED_CATEGORY" },
      ],
    });
    r = await putPref(u6, { timezone: "Europe/London", teamIds: [TEAM_A, 8880001], expected: { teamIds: [TEAM_A, 8880001] } });
    eq("unresolvable followed team does not block a save", r.status, 200);
    eq("padded legacy row is the same follow: not duplicated", (await rows(u6, "TEAM")).filter((x) => x.targetKey.includes(String(TEAM_A))).length, 1);
    r = await putPref(u6, { teamIds: [TEAM_B] });
    eq("replacing the list removes padded and unresolvable rows", [r.status, ids(r.json.preferences.teams)], [200, [TEAM_B]]);
    check("non-id and non-team legacy rows are not this endpoint's to touch", (await rows(u6)).some((x) => x.targetKey === "not-an-id") && (await rows(u6)).some((x) => x.targetKey === "RENAMED_CATEGORY"));

    // ------------------------------------------------------------------
    console.log("preferences: stale edits (two tabs)");
    const u7 = await mkUser("u7");
    await putPref(u7, { teamIds: [TEAM_A, TEAM_B], preferredMarkets: ["BTTS"] });
    const loaded = { teamIds: [TEAM_A, TEAM_B], preferredMarkets: ["BTTS"] }; // what both tabs loaded
    r = await putPref(u7, { teamIds: [TEAM_A, TEAM_B, TEAM_C], expected: { teamIds: loaded.teamIds } });
    eq("tab A adds a team with expected: 200", [r.status, ids(r.json.preferences.teams)], [200, [TEAM_A, TEAM_B, TEAM_C]]);
    r = await putPref(u7, { teamIds: [TEAM_B], expected: { teamIds: loaded.teamIds } });
    eq("tab B (stale) removes a team: 409 STALE_PREFERENCES", [r.status, r.json.code, r.json.stale], [409, "STALE_PREFERENCES", ["teamIds"]]);
    eq("409 carries the current state", ids(r.json.preferences.teams), [TEAM_A, TEAM_B, TEAM_C]);
    check("409 is private, no-store", isPrivate(r.headers));
    eq("409 preferences equal the stored state exactly", r.json.preferences, await getPref(u7));
    eq("nothing was written by the stale save", ids((await getPref(u7)).teams), [TEAM_A, TEAM_B, TEAM_C]);
    r = await putPref(u7, { preferredMarkets: ["OVER_UNDER"], expected: { teamIds: loaded.teamIds, preferredMarkets: loaded.preferredMarkets } });
    eq("stale expected for a list that is NOT being written is ignored", [r.status, ids(r.json.preferences.teams)], [200, [TEAM_A, TEAM_B, TEAM_C]]);
    r = await putPref(u7, { preferredMarkets: [], expected: { preferredMarkets: loaded.preferredMarkets } });
    eq("stale markets edit: 409 naming preferredMarkets", [r.status, r.json.stale], [409, ["preferredMarkets"]]);
    r = await putPref(u7, { teamIds: [TEAM_C, TEAM_B, TEAM_A], expected: { teamIds: [TEAM_A, TEAM_B, TEAM_C, TEAM_A] } });
    eq("expected compares as a set (order and repeats ignored)", r.status, 200);
    r = await putPref(u7, { teamIds: [TEAM_A], timezone: "Europe/London", expected: { teamIds: [TEAM_B] } });
    eq("stale edit changes no other field either (atomic)", [r.status, (await getPref(u7)).timezone], [409, "Africa/Lagos"]);
    r = await putPref(u7, { teamIds: [TEAM_B] });
    eq("without `expected`: last write wins, as before", [r.status, ids(r.json.preferences.teams)], [200, [TEAM_B]]);
    r = await putPref(u7, { leagueIds: [], expected: { leagueIds: [LEAGUE] } });
    eq("stale guard on an empty current list", [r.status, r.json.stale], [409, ["leagueIds"]]);
    const u7rowBefore = await prisma.userPreference.count({ where: { userId: u7 } });
    check("a rejected write leaves no extra state", u7rowBefore === 1);

    console.log("preferences: concurrent saves from the same base");
    const u8 = await mkUser("u8");
    await putPref(u8, { teamIds: [TEAM_A] });
    const [c1, c2] = await Promise.all([
      putPref(u8, { teamIds: [TEAM_A, TEAM_B], expected: { teamIds: [TEAM_A] } }),
      putPref(u8, { teamIds: [TEAM_A, TEAM_C], expected: { teamIds: [TEAM_A] } }),
    ]);
    eq("exactly one of two simultaneous saves wins", [c1.status, c2.status].sort(), [200, 409]);
    const finalTeams = ids((await getPref(u8)).teams);
    check("the loser's team did not leak in", finalTeams.length === 2 && finalTeams.includes(TEAM_A), JSON.stringify(finalTeams));

    // ------------------------------------------------------------------
    console.log("follows: validation and canonical keys");
    const f1 = await mkUser("f1");
    r = await follow(f1, { targetType: "TEAM", targetKey: String(TEAM_A), label: "Spoofed label" });
    eq("team follow: 201", r.status, 201);
    eq("canonical key stored, label is the canonical name", [r.json.follow.targetKey, r.json.follow.label.startsWith(TAG)], [String(TEAM_A), true]);
    r = await follow(f1, { targetType: "TEAM", targetKey: `000${TEAM_A}` });
    eq("padded spelling of a followed team does not duplicate", [r.status, (await rows(f1, "TEAM")).length], [201, 1]);
    r = await follow(f1, { targetType: "TEAM", targetKey: String(TEAM_A) });
    eq("repeat follow is idempotent", [r.json.created, (await rows(f1, "TEAM")).length], [false, 1]);
    for (const [type, key] of [["TEAM", String(TEAM_UNKNOWN)], ["TEAM", "abc"], ["TEAM", "-5"], ["TEAM", "1e3"], ["TEAM", "0"], ["TEAM", "123456789012"], ["LEAGUE", String(LEAGUE_UNKNOWN)], ["LEAGUE", "x"], ["CATEGORY", "NOT_A_CATEGORY"], ["PREDICTION", "nope"], ["PREDICTION", draft.id], ["VENUE", "1"]] as const) {
      r = await follow(f1, { targetType: type, targetKey: key });
      check(`rejected: ${type} ${key.slice(0, 14)}`, r.status === 400 && isPrivate(r.headers), `status ${r.status}`);
    }
    eq("rejections stored nothing", (await rows(f1)).length, 1);
    r = await follow(f1, { targetType: "LEAGUE", targetKey: String(LEAGUE) });
    eq("catalogue league: 201, canonical name", [r.status, typeof r.json.follow.label], [201, "string"]);
    r = await follow(f1, { targetType: "PREDICTION", targetKey: pub.id, label: "My match" });
    eq("published prediction follow: unchanged, client label kept", [r.status, r.json.follow.label], [201, "My match"]);
    r = await follow(f1, { targetType: "CATEGORY", targetKey: "TODAY", label: "Today tips" });
    eq("category follow: unchanged", [r.status, r.json.follow.targetKey], [201, "TODAY"]);
    eq("follows are visible through GET and private", await (async () => { const g = await call(f1, followRoute.GET, "/api/follows", "GET"); return [g.status, g.json.follows.length, isPrivate(g.headers)]; })(), [200, 4, true]);

    console.log("follows: legacy rows stay removable and are repaired on re-follow");
    const f2 = await mkUser("f2");
    await prisma.userFollow.createMany({
      data: [
        { userId: f2, targetType: "TEAM", targetKey: `0${TEAM_A}` },
        { userId: f2, targetType: "TEAM", targetKey: "8880002", label: "Gone FC" },
        { userId: f2, targetType: "TEAM", targetKey: "legacy-key" },
        { userId: f2, targetType: "LEAGUE", targetKey: "00077700" },
        { userId: f2, targetType: "CATEGORY", targetKey: "RENAMED_CATEGORY" },
        { userId: f2, targetType: "PREDICTION", targetKey: draft.id },
      ],
    });
    r = await follow(f2, { targetType: "TEAM", targetKey: String(TEAM_A) });
    eq("re-follow rewrites the padded row to the canonical key", [r.json.created, (await rows(f2, "TEAM")).map((x) => x.targetKey).sort()], [false, ["8880002", String(TEAM_A), "legacy-key"].sort()]);
    r = await unfollow(f2, { targetType: "TEAM", targetKey: "8880002" });
    eq("unresolvable team: removed", [r.status, r.json.removed], [200, 1]);
    r = await unfollow(f2, { targetType: "TEAM", targetKey: "legacy-key" });
    eq("non-numeric legacy key: removed by exact key", r.json.removed, 1);
    r = await unfollow(f2, { targetType: "LEAGUE", targetKey: "77700" });
    eq("padded league removed by its canonical id", r.json.removed, 1);
    r = await unfollow(f2, { targetType: "CATEGORY", targetKey: "RENAMED_CATEGORY" });
    eq("renamed category: removed", r.json.removed, 1);
    r = await unfollow(f2, { targetType: "PREDICTION", targetKey: draft.id });
    eq("withdrawn/unpublished prediction follow: removed", r.json.removed, 1);
    r = await unfollow(f2, { targetType: "TEAM", targetKey: String(TEAM_A) });
    eq("canonical team: removed", r.json.removed, 1);
    r = await unfollow(f2, { targetType: "TEAM", targetKey: String(TEAM_A) });
    eq("repeat removal: 200, removed 0", [r.status, r.json.removed], [200, 0]);
    eq("nothing left", (await rows(f2)).length, 0);
    // Two spellings of one id (possible before this change) go together.
    await prisma.userFollow.createMany({ data: [{ userId: f2, targetType: "TEAM", targetKey: `0${TEAM_B}` }, { userId: f2, targetType: "TEAM", targetKey: String(TEAM_B) }] });
    eq("both spellings are one favourite in the read model", ids((await getPref(f2)).teams), [TEAM_B]);
    r = await unfollow(f2, { targetType: "TEAM", targetKey: String(TEAM_B) });
    eq("both spellings removed together", [r.json.removed, (await rows(f2)).length], [2, 0]);

    console.log("follows: ownership");
    const f3 = await mkUser("f3");
    await follow(f3, { targetType: "TEAM", targetKey: String(TEAM_B) });
    r = await unfollow(f2, { targetType: "TEAM", targetKey: String(TEAM_B) });
    eq("another user's unfollow matches nothing", [r.json.removed, (await rows(f3, "TEAM")).length], [0, 1]);

    console.log("follows: cap");
    const f4 = await mkUser("f4");
    await prisma.userFollow.createMany({ data: Array.from({ length: 300 }, (_, i) => ({ userId: f4, targetType: "CATEGORY", targetKey: `LEGACY_${i}` })) });
    r = await follow(f4, { targetType: "TEAM", targetKey: String(TEAM_A) });
    eq("at the cap a new follow is refused (409, private)", [r.status, isPrivate(r.headers)], [409, true]);
    await prisma.userFollow.deleteMany({ where: { userId: f4, targetKey: "LEGACY_0" } });
    await follow(f4, { targetType: "TEAM", targetKey: String(TEAM_A) });
    r = await follow(f4, { targetType: "TEAM", targetKey: String(TEAM_A) });
    eq("re-following an existing item is allowed at the cap", [r.status, r.json.created], [201, false]);

    // ------------------------------------------------------------------
    console.log("follows: private headers on every response, gate order unchanged");
    const f5 = await mkUser("f5");
    const good = { targetType: "TEAM", targetKey: String(TEAM_A) };
    const cases: [string, number, Awaited<ReturnType<typeof follow>>][] = [
      ["POST ok", 201, await follow(f5, good)],
      ["POST 401 (no session)", 401, await follow(null, good)],
      ["POST 403 (foreign origin)", 403, await follow(f5, good, { origin: "https://evil.example" })],
      ["POST 400 (bad JSON)", 400, await follow(f5, "{not json")],
      ["POST 400 (unknown team)", 400, await follow(f5, { ...good, targetKey: String(TEAM_UNKNOWN) })],
      ["DELETE ok", 200, await unfollow(f5, good)],
      ["DELETE 401", 401, await unfollow(null, good)],
      ["DELETE 403", 403, await unfollow(f5, good, { origin: "https://evil.example" })],
      ["DELETE 400", 400, await unfollow(f5, { targetType: "TEAM" })],
      ["GET ok", 200, await call(f5, followRoute.GET, "/api/follows", "GET")],
      ["GET 401", 401, await call(null, followRoute.GET, "/api/follows", "GET")],
    ];
    for (const [label, status, res] of cases) check(`${label}: ${status} + private, no-store`, res.status === status && isPrivate(res.headers), `status ${res.status}, cache-control ${res.headers.get("cache-control")}`);
    const noOrigin = await call(f5, followRoute.POST, "/api/follows", "POST", good, { origin: "" });
    check("a missing Origin is still refused outside tests", noOrigin.status === 403 || process.env.NODE_ENV === "test", `status ${noOrigin.status}`);
    const forbiddenFirst = await follow(null, good, { origin: "https://evil.example" });
    eq("no session AND foreign origin: 401 wins (auth before origin)", forbiddenFirst.status, 401);

    const f6 = await mkUser("f6");
    let limited: Awaited<ReturnType<typeof unfollow>> | null = null;
    let allowed = 0;
    for (let i = 0; i < 70 && !limited; i++) {
      const x = await unfollow(f6, { targetType: "TEAM", targetKey: "1" });
      if (x.status === 429) limited = x;
      else allowed++;
    }
    check("rate limit still applies: 429 after the shared 60/min budget", !!limited && allowed === 60, `allowed ${allowed}`);
    check("429 is private and keeps retry-after", !!limited && isPrivate(limited.headers) && Number(limited.headers.get("retry-after")) > 0);

    console.log("preferences route: gate and headers unchanged");
    const p401 = await putPref(null, { timezone: "Europe/London" });
    const p403 = await putPref(u1, { timezone: "Europe/London" }, { origin: "https://evil.example" });
    const p400 = await putPref(u1, { expected: { teamIds: [1] }, bogus: true });
    eq("PUT 401 / 403 / 400, all private", [p401.status, p403.status, p400.status, isPrivate(p401.headers) && isPrivate(p403.headers) && isPrivate(p400.headers)], [401, 403, 400, true]);

    console.log("integration: favourites written by either endpoint are one set");
    const m1 = await mkUser("m1");
    await follow(m1, { targetType: "TEAM", targetKey: String(TEAM_A) });
    r = await putPref(m1, { teamIds: [TEAM_A, TEAM_B], expected: { teamIds: [TEAM_A] } });
    eq("team followed by button is the preferences 'expected' baseline", [r.status, ids(r.json.preferences.teams)], [200, [TEAM_A, TEAM_B]]);
    await unfollow(m1, { targetType: "TEAM", targetKey: String(TEAM_B) });
    eq("unfollow by button is visible to preferences", ids((await getPref(m1)).teams), [TEAM_A]);
    check("the pure data layer agrees with the route", ids((await data.readPersonalizationFresh(m1)).teams).join() === String(TEAM_A));
  } finally {
    await prisma.prediction.deleteMany({ where: { id: { in: predictionIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    check("cleanup: no test users remain", (await prisma.user.count({ where: { email: { startsWith: TAG } } })) === 0);
    await prisma.$disconnect();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
