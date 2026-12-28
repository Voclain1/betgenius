/** Display-only correct-score companion for Today/Featured rows.
 * Separate published CORRECT_SCORE row for same fixture; its result never
 * changes main tip outcome/settlement/track-record. */
export type CorrectScoreCompanion = { pick: string; score: string };
export function companionKey(r:{fixtureApiId?:number|null;homeTeam?:string|null;awayTeam?:string|null;kickoff?:string|Date|null;fixture?:any}):string|null{
 if(r.fixtureApiId) return `api:${r.fixtureApiId}`;
 const h=r.homeTeam??r.fixture?.homeTeam?.name, a=r.awayTeam??r.fixture?.awayTeam?.name, k=r.kickoff??r.fixture?.kickoff;
 if(!h||!a||!k) return null;
 return `name:${h.toLowerCase()}|${a.toLowerCase()}|${new Date(k).toISOString().slice(0,10)}`;
}
export function scoreLabel(selection:any,pick:string):string{
 const h=selection?.home,a=selection?.away;
 return Number.isInteger(h)&&Number.isInteger(a)?`${h}-${a}`:pick;
}
