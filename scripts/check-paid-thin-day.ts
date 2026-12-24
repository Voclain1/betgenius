/** Thin-day paid supply (24 Dec 2026): scope extension + severe review bands. Gate never moves. */
import { paidScopeFor, PAID_ANY_LEAGUE_IDS, PAID_THIN_DAY_FALLBACK_LEAGUE_IDS, PAID_THIN_DAY_DEEP_LEAGUE_IDS, PAID_WIDEST_LEAGUE_IDS } from "../src/lib/vipPremiumOverlay";
import { nearMissConfig, severeThinDayConfig, severeSupplyDay, assessNearMiss, type NearMissCandidate } from "../src/lib/paidNearMiss";
let pass=0, fail=0;
const eq=(n:string,g:unknown,w:unknown)=>{ if(JSON.stringify(g)===JSON.stringify(w)) pass++; else {fail++; console.log(`FAIL ${n}: got ${JSON.stringify(g)} want ${JSON.stringify(w)}`);} };
const now=new Date("2026-12-24T09:00:00Z");
const row=(leagueApiId:number,h=20)=>({leagueApiId,kickoff:new Date(now.getTime()+h*3_600_000),status:"SUCCEEDED"});
// Christmas Day shape: 2 paid-scope fixtures -> deep extension
const xmas=paidScopeFor([row(301),row(301,8)],now,{});
eq("xmas deep",xmas.thinDay,"deep");
eq("xmas includes fallback 41",xmas.leagueIds.has(41),true);
eq("xmas includes deep 43",xmas.leagueIds.has(43),true);
// 8 paid-scope -> fallback only
const thin=paidScopeFor(Array.from({length:8},()=>row(206)),now,{PAID_METALS:"off"});
eq("thin fallback",thin.thinDay,"fallback");
eq("thin excludes deep 43",thin.leagueIds.has(43),false);
// healthy 20 -> no extension
const healthy=paidScopeFor(Array.from({length:20},()=>row(39)),now,{PAID_METALS:"off"});
eq("healthy none",healthy.thinDay,null);
eq("healthy size",healthy.leagueIds.size,PAID_ANY_LEAGUE_IDS.length);
// rollback
eq("off rollback",paidScopeFor([row(301)],now,{PAID_METALS:"off",PAID_THIN_DAY_SCOPE:"off"}).thinDay,null);
eq("metals always widest",paidScopeFor(Array.from({length:20},()=>row(39)),now,{}).leagueIds.size,new Set(PAID_WIDEST_LEAGUE_IDS).size);
// women's excluded from extension
eq("no women fallback",PAID_THIN_DAY_FALLBACK_LEAGUE_IDS.includes(525),false);
eq("widest superset",PAID_WIDEST_LEAGUE_IDS.length>PAID_ANY_LEAGUE_IDS.length,true);
// severe review bands: human queue only
const cfg=nearMissConfig({}); const severe=severeThinDayConfig(cfg,{});
eq("severe day premium 0",severeSupplyDay(2,0,cfg),true);
eq("not severe 4/2",severeSupplyDay(4,2,cfg),false);
const cand:NearMissCandidate={id:"a",fixtureKey:"f",marketType:"DOUBLE_CHANCE",selectionKey:"1X",kickoffDay:"2026-12-25",calibratedConfidence:69,marketProbability:69,gapPP:3,bookmakers:4,quoteAgeMs:4*3_600_000,gateConfirmed:false,repeatsExisting:false};
eq("69/69 old quote normal cfg",assessNearMiss(cand,cfg),null);
eq("69/69 severe cfg VIP review",assessNearMiss(cand,severe)?.tier,"VIP");
eq("severe off rollback",severeThinDayConfig(cfg,{PAID_REVIEW_THIN_DAY:"off"}).vipMinCalibrated,70);
console.log(`paid-thin-day: ${pass} passed, ${fail} failed`);
if(fail) process.exit(1);
