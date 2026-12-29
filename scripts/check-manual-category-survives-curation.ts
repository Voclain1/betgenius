/**
 * An admin's hand-assigned category tag must survive automatic curation.
 *
 * Curation re-ranks GENIUS / VIP / PREMIUM / BANKER on every run and removes
 * any tag it did not choose itself, so a tag an admin added by hand used to be
 * gone by the next run. PredictionCategoryLink.manual marks such tags and
 * curation treats them as fixed points.
 *
 * Run: npx tsx scripts/check-manual-category-survives-curation.ts
 */
export {};
const react = require("react");
if (typeof react.cache !== "function") react.cache = (fn: unknown) => fn;

import { planCuration, planBankerCuration, type CurationRow } from "../src/lib/geniusCuration";
import { isManualCategoryTag } from "../src/lib/predictions";
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) failed++; };

const kickoff = new Date(Date.now() + 20 * 3_600_000);
const row = (id: string, fixture: number, over: Partial<CurationRow> = {}): CurationRow => ({
  id, leagueApiId: 39, confidence: 60, provenance: "STANDARD_CURATED", status: "PUBLISHED", marketType: "MATCH_WINNER",
  createdAt: new Date(Date.now() - 3_600_000), kickoff, fixtureApiId: fixture, homeTeamApiId: fixture * 2, awayTeamApiId: fixture * 2 + 1,
  categories: ["TODAY"], ...over,
} as CurationRow);

for (const category of ["VIP", "PREMIUM", "GENIUS"] as const) {
  // A low-confidence pick an admin tagged by hand: curation would otherwise drop it.
  const hand = row("hand", 1, { categories: ["TODAY", category], manualCategories: [category] });
  const auto = row("auto", 2, { categories: ["TODAY", category] });
  const plan = planCuration(category, [hand, auto]);
  check(`${category}: a hand-assigned tag is not removed`, !plan.removed.includes("hand") && plan.selectedIds.includes("hand"));
  check(`${category}: an automatic tag that fails the bar still is removed`, plan.removed.includes("auto"));
}

const handBanker = row("hb", 3, { categories: ["TODAY", "BANKER"], manualCategories: ["BANKER"] });
const autoBanker = row("ab", 4, { categories: ["TODAY", "BANKER"] });
const bp = planBankerCuration([handBanker, autoBanker], new Date());
check("BANKER: a hand-assigned tag is not removed", !bp.removed.includes("hb"));
check("BANKER: an automatic tag below the floor is removed", bp.removed.includes("ab"));

// Explicit re-add of a tag already held automatically (29 Dec 2026 incident:
// hand-added VIP pick stripped because its automatic VIP tag never upgraded).
const heldAuto = { heldManual: new Set<string>(), heldAll: new Set(["TODAY", "VIP"]), submitted: ["TODAY", "VIP"] };
check("explicitly re-adding a held automatic VIP tag marks it manual",
  isManualCategoryTag("VIP", { ...heldAuto, manual: true, manualCategories: ["VIP"] }));
check("a generic admin save does not freeze a held automatic tag",
  !isManualCategoryTag("VIP", { ...heldAuto, manual: true }));
check("an admin save marks a newly added tag manual",
  isManualCategoryTag("VIP", { heldManual: new Set(), heldAll: new Set(["TODAY"]), submitted: ["TODAY", "VIP"], manual: true }));
check("an automatic rewrite keeps a manual tag manual",
  isManualCategoryTag("VIP", { heldManual: new Set(["VIP"]), heldAll: new Set(["VIP"]), submitted: ["VIP"] }));

// The writer and the dedup step must carry the flag.
const preds = readFileSync("src/lib/predictions.ts", "utf8");
check("setPredictionCategories stores manual on the links it creates", /manual: isManual\(category\)/.test(preds));
check("an automatic rewrite keeps existing manual flags", /heldManual\.has\(category\)/.test(preds));
check("generic saves only mark newly added tags manual", /!state\.heldAll\.has\(category\)/.test(preds));
check("explicit manualCategories are honoured by the writer", /manualCategories/.test(preds));
check("admin approve/publish locks paid tags", /protectPaidCategoryTags/.test(preds)
  && /protectPaidTags: true/.test(readFileSync("src/app/api/admin/predictions/bulk/route.ts", "utf8"))
  && /protectPaidCategoryTags\(tx, params\.id\)/.test(readFileSync("src/app/api/admin/predictions/[id]/route.ts", "utf8")));
check("bulk category add passes the explicit add list", /manualCategories: parsed\.data\.add/.test(readFileSync("src/app/api/admin/predictions/bulk/route.ts", "utf8")));
check("single-row editor passes only explicitly submitted categories", /manualCategories: categories \?\? \[\]/.test(readFileSync("src/app/api/admin/predictions/[id]/route.ts", "utf8")));
check("curation deletes never touch manual tags", (readFileSync("src/lib/geniusCuration.ts", "utf8").match(/manual: false/g) ?? []).length >= 2);
for (const f of ["src/app/api/admin/predictions/[id]/route.ts", "src/app/api/admin/predictions/bulk/route.ts", "src/app/api/admin/predictions/route.ts"]) {
  check(`${f} saves with manual: true`, /manual: true/.test(readFileSync(f, "utf8")));
}
check("the dedicated-pick dedup never deletes a manual paid tag", /manual: false/.test(readFileSync("src/lib/vipPremiumPipeline.ts", "utf8")));

if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("all checks passed");
