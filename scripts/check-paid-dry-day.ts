/**
 * Paid-tier dry-day fix (21 Dec 2026): provider-calibrated confidence,
 * widened scope always eligible, 72h look-ahead, spare-quota default on,
 * env-configurable quota. Pins the new defaults and the unchanged gates.
 */
import { calibratedPaidConfidence, paidConfidenceOffset, paidProviderOf } from "../src/lib/paidConfidenceCalibration";
import { paidScopeFor, paidCurationWidened, paidWidenedScopeAlways, paidLookaheadHours, inVipPremiumWindow, spareQuotaWideningMode, paidTierFor, PAID_ANY_LEAGUE_IDS, PAID_CORE_LEAGUE_IDS, PAID_WIDEST_LEAGUE_IDS } from "../src/lib/vipPremiumOverlay";
import { paidDailyAttempts, paidDailySpendCap } from "../src/lib/vipQuotaExperiment";
import { evaluateMarketConfirmed } from "../src/lib/marketConfirmed";

let pass = 0, fail = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; }
  else { fail++; console.log(`FAIL ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`); }
};

// Calibration offsets
eq("gemini reference", calibratedPaidConfidence(75, "gemini:gemini-2.5-flash", {}), 75);
eq("anthropic raw 68 = calibrated 75", calibratedPaidConfidence(68, "anthropic:claude-haiku-5-5", {}), 75);
eq("anthropic raw 73 = premium floor 80", calibratedPaidConfidence(73, "anthropic:claude-haiku-5-5", {}), 80);
eq("openai provisional +3", calibratedPaidConfidence(72, "openai:gpt-6-luna", {}), 75);
eq("groq provisional +3", calibratedPaidConfidence(72, "groq:llama", {}), 75);
eq("unknown provider no offset", calibratedPaidConfidence(68, "meta:muse-ember-1.1", {}), 68);
eq("no model no offset", calibratedPaidConfidence(68, null, {}), 68);
eq("legacy no offset", calibratedPaidConfidence(68, "legacy", {}), 68);
eq("clamp 100", calibratedPaidConfidence(97, "anthropic:x", {}), 100);
eq("kill switch", calibratedPaidConfidence(68, "anthropic:x", { PAID_PROVIDER_CALIBRATION: "off" }), 68);
eq("per-provider override", paidConfidenceOffset("anthropic:x", { PAID_CONF_OFFSET_ANTHROPIC: "5" }), 5);
eq("override clamped", paidConfidenceOffset("anthropic:x", { PAID_CONF_OFFSET_ANTHROPIC: "99" }), 12);
eq("provider parse", paidProviderOf("OpenAI:gpt-6-luna"), "openai");

// Tiering on calibrated confidence; market gates unchanged
eq("claude 68 + market 78 = VIP", paidTierFor({ confirmed: true, marketProbability: 78 }, 68, "anthropic:x"), "VIP");
eq("claude 73 + market 82 = PREMIUM", paidTierFor({ confirmed: true, marketProbability: 82 }, 73, "anthropic:x"), "PREMIUM");
eq("claude 67 + market 82 = nothing", paidTierFor({ confirmed: true, marketProbability: 82 }, 67, "anthropic:x"), null);
eq("gemini 74 = nothing", paidTierFor({ confirmed: true, marketProbability: 82 }, 74, "gemini:x"), null);
eq("too short still nothing", paidTierFor({ confirmed: true, marketProbability: 90 }, 90, "anthropic:x"), null);
eq("unconfirmed still nothing", paidTierFor({ confirmed: false, marketProbability: 82 }, 90, "anthropic:x"), null);

// Gate: calibrated floor, raw echoed
const odds = { markets: [{ market: "Match Winner", selections: [
  { value: "Home", median: 1.22, best: 1.25, bookmakers: 8 },
  { value: "Draw", median: 6.5, best: 7, bookmakers: 8 },
  { value: "Away", median: 12, best: 13, bookmakers: 8 },
] }] } as never;
const now = new Date("2026-12-21T10:00:00Z");
const v = evaluateMarketConfirmed({ marketType: "MATCH_WINNER", selection: { value: "HOME" } as never, confidence: 69, model: "anthropic:claude-haiku-5-5", odds, fetchedAt: now, now });
eq("gate confirms claude 69 vs ~78 market", v.confirmed, true);
eq("gate echoes raw", v.modelProbability, 69);
eq("gate calibrated 76", v.calibratedConfidence, 76);
const vRaw = evaluateMarketConfirmed({ marketType: "MATCH_WINNER", selection: { value: "HOME" } as never, confidence: 69, odds, fetchedAt: now, now });
eq("gate without provider unchanged", [vRaw.confirmed, vRaw.reason], [false, "MODEL_BELOW_FLOOR"]);

// Widened scope default on, off restores thin-only
eq("widened always default", paidWidenedScopeAlways({}), true);
eq("widened off switch", paidWidenedScopeAlways({ PAID_WIDENED_SCOPE: "off" }), false);
const healthyCore = [1, 2, 3, 4].map((i) => ({ leagueApiId: PAID_CORE_LEAGUE_IDS[0], kickoff: new Date(now.getTime() + 20 * 3_600_000), status: "SUCCEEDED", fixtureApiId: i }));
eq("4 covered fixtures is thin: widest scope", paidScopeFor(healthyCore, now, {}).leagueIds.size, PAID_WIDEST_LEAGUE_IDS.length);
eq("healthy slate no thin extension", paidScopeFor(Array.from({length:20},(_,i)=>({leagueApiId:PAID_CORE_LEAGUE_IDS[0],kickoff:new Date(now.getTime()+20*3_600_000),status:"SUCCEEDED",fixtureApiId:i})), now, { PAID_METALS: "off" }).leagueIds.size, PAID_ANY_LEAGUE_IDS.length);
eq("healthy core not widened when off", paidScopeFor(healthyCore, now, { PAID_METALS: "off", PAID_WIDENED_SCOPE: "off" }).widened, false);
eq("curation widened default", paidCurationWidened([], {}), true);
eq("curation widened off + healthy core", paidCurationWidened(healthyCore.map((r, i) => ({ id: String(i), leagueApiId: r.leagueApiId, fixtureApiId: i })), { PAID_WIDENED_SCOPE: "off" }), false);

// Look-ahead
eq("lookahead default 72", paidLookaheadHours({}), 72);
eq("lookahead clamp low", paidLookaheadHours({ PAID_LOOKAHEAD_HOURS: "24" }), 48);
eq("lookahead clamp high", paidLookaheadHours({ PAID_LOOKAHEAD_HOURS: "200" }), 96);
eq("60h fixture in window", inVipPremiumWindow(new Date(now.getTime() + 60 * 3_600_000), now, {}), true);
eq("80h fixture out of window", inVipPremiumWindow(new Date(now.getTime() + 80 * 3_600_000), now, {}), false);
eq("6h fixture in window since 3h lead (26 Dec 2026)", inVipPremiumWindow(new Date(now.getTime() + 6 * 3_600_000), now, {}), true);
eq("2h fixture out (under 3h lead)", inVipPremiumWindow(new Date(now.getTime() + 2 * 3_600_000), now, {}), false);

// Spare quota + quota env
eq("spare quota default on", spareQuotaWideningMode({}), "on");
eq("spare quota shadow explicit", spareQuotaWideningMode({ PAID_SPARE_QUOTA_WIDENING: "shadow" }), "shadow");
eq("spare quota off explicit", spareQuotaWideningMode({ PAID_SPARE_QUOTA_WIDENING: "off" }), "off");
eq("attempts default metals 32", paidDailyAttempts({}), 32);
eq("attempts default metals-off 16", paidDailyAttempts({ PAID_METALS: "off" }), 16);
eq("attempts env", paidDailyAttempts({ PAID_DAILY_ATTEMPTS: "24" }), 24);
eq("attempts clamp", paidDailyAttempts({ PAID_DAILY_ATTEMPTS: "99" }), 32);
eq("attempts invalid falls back", paidDailyAttempts({ PAID_DAILY_ATTEMPTS: "x" }), 32);
eq("spend cap default metals 48", paidDailySpendCap({}), 48);
eq("spend cap env", paidDailySpendCap({ PAID_DAILY_SPEND_CAP: "36" }), 36);

console.log(`check-paid-dry-day: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
