import { PAID_METALS, type PaidMetal } from "./paidMetals";
export const METAL_PROMISE: Record<PaidMetal,{title:string;body:string;stake:string}> = {
 PLATINUM:{title:"Best quality",body:"Our strongest picks. Premium only.",stake:"Banker material"},
 GOLD:{title:"Core quality",body:"Strong picks for consistent winning.",stake:"Banker material"},
 SILVER:{title:"More games",body:"Solid picks with bigger prices.",stake:"Flat stake"},
 BRONZE:{title:"Bigger ROI chance",body:"More risk, clearly labelled.",stake:"Smaller stake"},
};
const rank=(m:PaidMetal)=>PAID_METALS.indexOf(m);
/** One pick per game, ranked Platinum→Bronze. Count is games, never rows. */
export function rankPaidSlate<T extends {id:string;fixtureKey?:string|null;homeTeam?:string|null;awayTeam?:string|null;kickoff?:Date|null;confidence?:number|null;odds?:number|null}>(rows:readonly T[],metal:(r:T)=>PaidMetal|null){
 const best=new Map<string,{row:T;metal:PaidMetal;score:number}>();
 for(const row of rows){const m=metal(row)??"SILVER";const key=row.fixtureKey||`${row.homeTeam}|${row.awayTeam}|${row.kickoff?.toISOString()}`||row.id;const score=(row.confidence??0)+(row.odds?Math.min(row.odds,3)*2:0);const cur=best.get(key);if(!cur||rank(m)<rank(cur.metal)||(m===cur.metal&&score>cur.score))best.set(key,{row,metal:m,score});}
 const games=[...best.values()].sort((a,b)=>rank(a.metal)-rank(b.metal)||b.score-a.score);
 return {games:games.length,sections:PAID_METALS.map(m=>({metal:m,rows:games.filter(g=>g.metal===m).map(g=>g.row),...METAL_PROMISE[m]})).filter(s=>s.rows.length)};
}
