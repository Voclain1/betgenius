// Shadow odds capture + CLV. Flag ODDS_CAPTURE=shadow enables capture
// helpers; default off, no production path imports this yet. Append-only:
// entry row at publish, closing row pre-kickoff, never mutated/backfilled.
export type OddsCaptureKind = "ENTRY" | "CLOSING";
export function oddsCaptureEnabled(env: Record<string,string|undefined>=process.env){return env.ODDS_CAPTURE==="shadow";}
export function impliedProb(odds:number){return odds>1?1/odds:null;}
export function devigProb(odds:number, overround:number){const p=impliedProb(odds);return p&&overround>0?p/overround:null;}
export function clvPoints(entry:number, closing:number){const e=impliedProb(entry),c=impliedProb(closing);return e&&c?+(100*(c-e)).toFixed(3):null;}
export function beatClose(entry:number,closing:number){return entry>1&&closing>1?entry>closing:null;}
export function oddsBand(o:number){return o<1.2?"<1.20":o<1.35?"1.20-1.34":o<1.5?"1.35-1.49":o<1.7?"1.50-1.69":o<2?"1.70-1.99":"2.00+";}
export function validCapture(c:{kind:OddsCaptureKind;odds:number;bookmakerCount:number;capturedAt:Date;kickoff:Date}){
 return c.odds>1&&c.odds<100&&c.bookmakerCount>=1&&c.capturedAt<c.kickoff;
}
export function summariseClv(rows:{entry:number;closing:number}[]){
 const v=rows.map(r=>clvPoints(r.entry,r.closing)).filter((x):x is number=>x!==null);
 return {n:v.length,meanClvPoints:v.length?+(v.reduce((a,b)=>a+b,0)/v.length).toFixed(3):null,
 beatCloseRate:rows.length?+(rows.filter(r=>beatClose(r.entry,r.closing)).length/rows.length).toFixed(4):null};
}
