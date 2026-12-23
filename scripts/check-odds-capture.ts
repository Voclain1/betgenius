import assert from "node:assert";
import {clvPoints,beatClose,oddsBand,validCapture,summariseClv,oddsCaptureEnabled} from "../src/lib/oddsCapture";
assert.equal(oddsCaptureEnabled({}),false);
assert.equal(oddsCaptureEnabled({ODDS_CAPTURE:"shadow"}),true);
assert.ok((clvPoints(2.0,1.8)??0)>0);
assert.equal(beatClose(2.0,1.8),true);
assert.equal(oddsBand(1.19),"<1.20"); assert.equal(oddsBand(1.6),"1.50-1.69");
assert.equal(validCapture({kind:"ENTRY",odds:1.8,bookmakerCount:5,capturedAt:new Date(0),kickoff:new Date(1000)}),true);
assert.equal(validCapture({kind:"ENTRY",odds:1.8,bookmakerCount:5,capturedAt:new Date(2000),kickoff:new Date(1000)}),false);
assert.equal(summariseClv([{entry:2,closing:1.8}]).n,1);
import { captureKindsDue } from "../src/lib/oddsCaptureSweep";
const now=new Date("2026-12-24T12:00:00Z");
assert.deepEqual(captureKindsDue({publishedAt:new Date("2026-12-24T11:00:00Z"),kickoff:new Date("2026-12-24T20:00:00Z")},now,new Set()),["ENTRY"]);
assert.deepEqual(captureKindsDue({publishedAt:new Date("2026-12-24T00:00:00Z"),kickoff:new Date("2026-12-24T13:00:00Z")},now,new Set(["ENTRY"])),["CLOSING"]);
assert.deepEqual(captureKindsDue({publishedAt:new Date("2026-12-24T00:00:00Z"),kickoff:new Date("2026-12-24T20:00:00Z")},now,new Set()),[]); // missed entry never backfilled
assert.deepEqual(captureKindsDue({publishedAt:now,kickoff:new Date("2026-12-24T11:00:00Z")},now,new Set()),[]); // past kickoff
console.log("check-odds-capture: 12 passed");
