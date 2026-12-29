import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { isAdmin } from "@/lib/access";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { assertPublicationFixture, protectPaidCategoryTags, setPredictionCategories, reviewTransition, reviewBlockedByKickoff } from "@/lib/predictions";
import { GOALS, withGoalsCategory } from "@/lib/goalsCategory";
import { hiddenLegCategoryEditError, HiddenComboLegError } from "@/lib/comboLegs";
import { setBetOfTheDay } from "@/lib/betOfTheDay";
import { comboMarketEditError, isComboPrediction, mergeEditedCategories } from "@/lib/comboAdmin";
import { ADMIN_MARKET_TYPES, isValidSelection, deriveMarketAndPick, deriveOverUnderText } from "@/lib/markets";
import { z } from "zod";
import { parseStoredContext, parseStoredProvenance } from "@/lib/ai/context";
import { assessSavedGenerationEvidence } from "@/lib/ai/evidenceReadiness";
import { historicalEvidenceFor } from "@/lib/evidenceReview";
import { withNoFootballApiCalls } from "@/lib/football/api-football";
import { normalizeLeagueName } from "@/lib/leagues";
import { oddsForRows, publishPriceProblem } from "@/lib/reviewQueue";
import { recordPredictionEvents } from "@/lib/notifications";
import { DuplicateReviewRequired, lockFixtureForPublication, reviewFeaturedDuplicate } from "@/lib/duplicatePublication";
import { assertFreeSingleRoom, countsAsFreeSingle, FREE_SINGLE_CAP_MESSAGE, FreeSingleCapError } from "@/lib/freeSingleCap";
import { broadcastTopPrediction } from "@/lib/topPredictions";
import { curateBankerTips, curateGeniusTips } from "@/lib/geniusCuration";
import { leagueTeamMismatch, LEAGUE_TEAM_MISMATCH } from "@/lib/leagueTeamCheck";

export async function GET(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const prediction = await prisma.prediction.findUnique({
    where: { id: params.id },
    include: {
      categories: true,
      fixture: { include: { homeTeam: true, awayTeam: true, league: true } },
      author: { select: { name: true, email: true } },
      settledBy: { select: { name: true, email: true } },
      rewriteRequestedBy: { select: { name: true, email: true } },
      aiJob: { select: { model: true, context: true } },
    },
  });
  if (!prediction) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Summarise the exact saved prompt evidence rather than treating
  // contextComplete=false as proof no sporting data was used. The early
  // cache-only route also uses that flag when cached evidence is stale.
  // Keep the raw digest server-side; the admin needs only its coverage counts.
  const provenance = prediction.aiJob ? parseStoredProvenance(prediction.aiJob.context) : null;
  const evidenceReview = prediction.aiJob
    ? {
        ...assessSavedGenerationEvidence(parseStoredContext(prediction.aiJob.context), prediction.contextComplete),
        // Per-part freshness recorded at generation (jobs from 22 Nov 2026 on).
        // Statuses, ages and tolerances only; no raw evidence leaves the server.
        freshness: provenance
          ? (["homeTeam", "awayTeam", "standings", "h2h"] as const).map((part) => ({
              part, status: provenance[part].status, ageHours: provenance[part].ageHours,
              toleranceHours: provenance[part].toleranceHours, supersededBy: provenance[part].supersededBy ?? null,
              unverifiedMatch: provenance[part].unverifiedMatch ?? null,
            }))
          : null,
      }
    : null;
  // Full historical classification (src/lib/ai/historicalEvidence.ts):
  // evidence age at generation and matches missed at generation, from saved
  // snapshots and captured kickoffs only. Read-only; never calls the provider.
  const historical = prediction.aiJob ? await withNoFootballApiCalls(() => historicalEvidenceFor(prediction.id)) : null;
  const result = { ...prediction,
    aiJob: prediction.aiJob ? { model: prediction.aiJob.model } : null,
    evidenceReview: evidenceReview ? { ...evidenceReview, historical } : null,
  };
  return NextResponse.json({ prediction: result });
}

const Patch = z.object({
  action: z.enum(["APPROVE", "PUBLISH", "ARCHIVE", "EDIT", "SETTLE", "PIN_BET_OF_THE_DAY", "NOTIFY_TOP_PREDICTION"]),
  patch: z
    .object({
      correctionReason: z.string().trim().min(8).max(500).optional(),
      outcome: z.enum(["PENDING", "WON", "LOST", "VOID"]).optional(),
      finalHomeScore: z.number().int().min(0).nullable().optional(),
      finalAwayScore: z.number().int().min(0).nullable().optional(),
      confidence: z.number().min(0).max(100).optional(),
      reasoning: z.string().optional(),
      matchPreview: z.string().optional(),
      // BET_OF_THE_DAY is deliberately NOT settable here. The generic category
      // editor writes via setPredictionCategories, which replaces one row's
      // tags with no visibility of any other row — so allowing it would let two
      // predictions hold the single slot at once. It moves only through the
      // PIN_BET_OF_THE_DAY action below, which is transactional.
      // SAME_GAME_DOUBLE is not editable either, for the same reason: it is
      // carried through by mergeEditedCategories. The at-least-one rule is
      // enforced there, so a double (whose only tag may be SAME_GAME_DOUBLE)
      // can be saved with no editorial category while ordinary rows cannot.
      categories: z.array(z.enum(["FEATURED", "GENIUS", "TODAY", "BANKER", "VIP", "PREMIUM"])).optional(),
      leagueApiId: z.number().nullable().optional(),
      leagueName: z.string().nullable().optional(),
      homeTeam: z.string().nullable().optional(),
      awayTeam: z.string().nullable().optional(),
      kickoff: z.coerce.date().nullable().optional(),
      leagueConfirmed: z.boolean().optional(),
      marketType: z.enum(ADMIN_MARKET_TYPES).optional(),
      selection: z.any().optional(),
      otherMarket: z.string().optional(),
      otherPick: z.string().optional(),
      ouLine: z.number().positive().nullable().optional(),
      ouDirection: z.enum(["OVER", "UNDER"]).nullable().optional(),
    })
    .optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const parsed = Patch.safeParse(await req.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const { action, patch } = parsed.data;
  const before = await prisma.prediction.findUnique({ where: { id: params.id }, include: { categories: true, aiJob: { select: { prompt: true } } } });
  if (!before) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { correctionReason, leagueConfirmed, categories, marketType, selection, otherMarket, otherPick, ouLine, ouDirection, outcome, finalHomeScore, finalAwayScore, ...rest } =
    patch ?? {};

  // Only when this save changes the competition or the teams: re-saving a row
  // that is already filed somewhere must never be blocked by an unrelated edit.
  const placementChanged =
    (rest.leagueApiId !== undefined && rest.leagueApiId !== before.leagueApiId) ||
    (rest.homeTeam !== undefined && rest.homeTeam !== before.homeTeam) ||
    (rest.awayTeam !== undefined && rest.awayTeam !== before.awayTeam);
  if (!leagueConfirmed && placementChanged && !isComboPrediction(before)) {
    const mismatch = await leagueTeamMismatch({
      leagueApiId: rest.leagueApiId !== undefined ? rest.leagueApiId : before.leagueApiId,
      leagueName: rest.leagueName !== undefined ? rest.leagueName : before.leagueName,
      home: rest.homeTeam !== undefined ? rest.homeTeam : before.homeTeam,
      away: rest.awayTeam !== undefined ? rest.awayTeam : before.awayTeam,
      fixtureApiId: before.fixtureApiId,
    });
    if (mismatch) return NextResponse.json({ error: mismatch, code: LEAGUE_TEAM_MISMATCH }, { status: 409 });
  }

  const comboError = comboMarketEditError(isComboPrediction(before), { marketType, selection, otherMarket, otherPick, ouLine, ouDirection });
  if (comboError) return NextResponse.json({ error: comboError }, { status: 400 });
  // Resolved up front so a rejected category set writes nothing at all.
  const held = before.categories.map((c) => c.category);
  // A hidden combo leg takes no category edit: its only category is
  // SAME_GAME_DOUBLE (src/lib/comboLegs.ts). Refused before anything is written.
  const legEditError = categories ? hiddenLegCategoryEditError(before.marketType, held, categories) : null;
  if (legEditError) return NextResponse.json({ error: legEditError }, { status: 400 });
  const merged = categories ? mergeEditedCategories(held, categories) : null;
  // A Goals-pass row is filed under GOALS alone, which the editor never sends,
  // so its save carries no editorial category. That is allowed here; the
  // derived-category check below still refuses the save if the market it ends
  // up with no longer qualifies and the row would be left with nothing.
  const nextCategories =
    merged && !merged.ok && categories!.length === 0 && held.includes(GOALS) ? { ok: true as const, categories: [] as string[] } : merged;
  if (nextCategories && !nextCategories.ok) return NextResponse.json({ error: nextCategories.error }, { status: 400 });

  const correction = action === "SETTLE" && before.outcome !== "PENDING" &&
    (outcome !== before.outcome || (finalHomeScore !== undefined && finalHomeScore !== before.finalHomeScore) || (finalAwayScore !== undefined && finalAwayScore !== before.finalAwayScore));
  if (correction && !correctionReason) return NextResponse.json({error:"A correction reason is required to change an existing settlement"},{status:409});
  if (action === "SETTLE" && !correction && before.outcome !== "PENDING") return NextResponse.json({prediction:before,replayed:true});
  const data: any = { ...rest };
  if (rest.leagueName !== undefined) {
    const leagueName = rest.leagueName === null ? null : normalizeLeagueName(rest.leagueName);
    if (rest.leagueName !== null && !leagueName) {
      return NextResponse.json({ error: "leagueName must be a real competition name, not a placeholder" }, { status: 400 });
    }
    data.leagueName = leagueName;
  }

  if (marketType) {
    if (marketType === "OTHER") {
      if (!otherMarket || !otherPick) {
        return NextResponse.json({ error: "market and pick are required when market type is Other" }, { status: 400 });
      }
      data.marketType = marketType;
      data.selection = Prisma.DbNull;
      data.manualSettlementOnly = true;
      data.market = otherMarket;
      data.pick = otherPick;
    } else if (!isValidSelection(marketType, selection)) {
      return NextResponse.json({ error: `Selection is incomplete for market type ${marketType}` }, { status: 400 });
    } else {
      const { market, pick } = deriveMarketAndPick(marketType, selection, rest.homeTeam ?? undefined, rest.awayTeam ?? undefined);
      data.marketType = marketType;
      data.selection = selection;
      data.manualSettlementOnly = false;
      data.market = market;
      data.pick = pick;
    }
  }

  if (ouLine !== undefined || ouDirection !== undefined) {
    data.ouLine = ouLine ?? null;
    data.ouDirection = ouDirection ?? null;
    data.overUnder = deriveOverUnderText(data.ouLine, data.ouDirection);
  }

  // The market this row will hold once the patch lands. GOALS is derived from
  // it (src/lib/goalsCategory.ts), and the category write below runs BEFORE the
  // field update, so reading the stored market there would see the old one.
  // A market edit therefore rewrites categories even when the editor did not
  // touch them: that is what adds or removes GOALS.
  const marketEdited = data.marketType !== undefined;
  const effectiveMarket = marketEdited
    ? { marketType: data.marketType as string, selection: data.marketType === "OTHER" ? null : data.selection }
    : before;
  const heldCategories = before.categories.length ? before.categories.map((c) => c.category) : [before.category];
  const categoriesToWrite = nextCategories?.ok ? nextCategories.categories : marketEdited ? heldCategories : null;
  if (categoriesToWrite && withGoalsCategory(categoriesToWrite, effectiveMarket).length === 0) {
    return NextResponse.json({ error: "At least one category is required" }, { status: 400 });
  }

  if (action === "NOTIFY_TOP_PREDICTION") {
    // Returned early for the same reason as the pin below: this is not a field
    // patch, and falling through would write `data` as well.
    //
    // The route ENQUEUES AN EVENT and nothing else. It does not import web-push,
    // does not load subscriptions and does not know who the recipients are -
    // all of that is the dispatcher's job, reached on its own schedule. An
    // admin page that sent pushes directly would be a second delivery system
    // with none of the pipeline's preference checks, caps or retries.
    //
    // The source is derived from the tags the row already holds rather than
    // asked for, so one button covers every editorial case and an admin cannot
    // mislabel a broadcast.
    const source = before.categories.some((c) => c.category === "BET_OF_THE_DAY")
      ? "BET_OF_THE_DAY"
      : before.categories.some((c) => c.category === "BANKER")
        ? "BANKER"
        : "ADMIN_PINNED";
    const result = await broadcastTopPrediction(params.id, source);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.reason === "not-found" ? "Not found" : "Only a PUBLISHED, unsettled prediction can be featured as a notification" },
        { status: result.reason === "not-found" ? 404 : 400 },
      );
    }
    // Idempotent: a repeat press finds the same eventKey and reports it rather
    // than broadcasting again. See broadcastTopPrediction.
    return NextResponse.json({ ok: true, source, alreadyBroadcast: result.alreadyBroadcast });
  }

  if (action === "PIN_BET_OF_THE_DAY") {
    // Handled entirely by setBetOfTheDay's transaction and returned early:
    // moving the tag is not a field patch, and letting it fall through to the
    // generic update below would write `data` a second time.
    const target = await prisma.prediction.findUnique({ where: { id: params.id }, select: { status: true } });
    if (!target) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (target.status !== "PUBLISHED") {
      return NextResponse.json({ error: "Only a PUBLISHED prediction can be pinned as Bet of the Day" }, { status: 400 });
    }
    try {
      const pinned = await setBetOfTheDay(params.id, session!.user.id);
      return NextResponse.json({ prediction: pinned, pinned: true });
    } catch (error) {
      if (error instanceof HiddenComboLegError) return NextResponse.json({ error: error.message }, { status: 400 });
      throw error;
    }
  }

  // Kicked off: no approval or publication. The same save may be correcting the
  // kickoff itself, so the edited value wins over the stored one.
  const kickoffBlock = reviewBlockedByKickoff(action, rest.kickoff !== undefined ? rest.kickoff : before.kickoff);
  if (kickoffBlock) return NextResponse.json({ error: kickoffBlock }, { status: 409 });
  if (action === "PUBLISH" || action === "APPROVE") {
    try { await assertPublicationFixture({...before,...data}); }
    catch(error) { return NextResponse.json({error:error instanceof Error?error.message:"PUBLICATION_BLOCKED"},{status:409}); }
    if (action === "PUBLISH" && before.status === "PUBLISHED") return NextResponse.json({prediction:before,replayed:true});
    // A generated pick priced too short to be worth tipping (or an unpriceable
    // team total) is held until its market is edited: judged on the market this
    // save leaves it with, so changing the market and publishing in one go works.
    if (before.status !== "PUBLISHED") {
      const odds = (await oddsForRows([before])).get(before.id) ?? null;
      const priceProblem = publishPriceProblem({ marketType: effectiveMarket.marketType, selection: effectiveMarket.selection, aiJobId: before.aiJobId, jobPrompt: before.aiJob?.prompt ?? null }, odds);
      if (priceProblem) return NextResponse.json({ error: `Not published: ${priceProblem}. Edit the pick to a market that pays, or archive it.` }, { status: 409 });
    }
  }

  if (action === "APPROVE" || action === "PUBLISH" || action === "ARCHIVE") {
    // Shared with the bulk endpoint so the two can't drift — see
    // reviewTransition in src/lib/predictions.ts.
    const existing = await prisma.prediction.findUnique({ where: { id: params.id }, select: { approvedById: true } });
    Object.assign(data, reviewTransition(action, session!.user.id, { approvedById: data.approvedById ?? existing?.approvedById ?? null }));
  } else if (action === "SETTLE") {
    if (!outcome) return NextResponse.json({ error: "outcome is required to settle a prediction" }, { status: 400 });
    data.outcome = outcome;
    data.settledById = session!.user.id;
    data.settledAt = new Date();
    data.settlementNote = correctionReason ?? null;
    if (finalHomeScore !== undefined) data.finalHomeScore = finalHomeScore;
    if (finalAwayScore !== undefined) data.finalAwayScore = finalAwayScore;
  }

  const updated = await prisma.$transaction(async (tx) => {
    const claim = await tx.prediction.updateMany({where:{id:params.id,updatedAt:before.updatedAt},data:{updatedAt:new Date()}});
    if (claim.count !== 1) return null;
    if (action === "PUBLISH" || action === "APPROVE") await assertPublicationFixture({...before,...data},tx);
    // A second FEATURED single on a fixture needs the side-by-side review in the
    // admin queue (bulk endpoint); this endpoint fails closed rather than publish it.
    if (action === "PUBLISH" && before.status !== "PUBLISHED") {
      const full = await tx.prediction.findUnique({ where: { id: params.id }, include: { categories: true } });
      if (full) await lockFixtureForPublication(tx, full);
      const review = full ? await reviewFeaturedDuplicate(tx, full) : null;
      if (review) throw new DuplicateReviewRequired(review);
    }
  if (categoriesToWrite) {
    // The editor cannot see or send BET_OF_THE_DAY or SAME_GAME_DOUBLE (they
    // are not among its checkboxes), so a plain replace would silently strip
    // the Bet of the Day slot, or drop a double out of Combo Bets, the next
    // time anyone saved an unrelated field. mergeEditedCategories carries both
    // through; only the pin action moves BET_OF_THE_DAY. GOALS is not carried
    // at all: it is re-derived from effectiveMarket on every write.
    // Only categories the editor explicitly submitted count as hand-assigned;
    // a market-only rewrite (categoriesToWrite = held tags) freezes nothing.
    await setPredictionCategories(params.id, categoriesToWrite, effectiveMarket, tx, { manual: true, manualCategories: categories ?? [] });
  }
    // At most two free picks on a match. Checked against what the row WILL be
    // (its edited market and categories), whenever this save makes it a public
    // free single it was not before: a publish, or an edit that moves a
    // published paid pick or combo leg into a free feed.
    const finalStatus = (data.status as string | undefined) ?? before.status;
    if (finalStatus === "PUBLISHED") {
      const finalRow = { ...before, marketType: (data.marketType as string | undefined) ?? before.marketType,
        categories: categoriesToWrite ? withGoalsCategory(categoriesToWrite, effectiveMarket) : before.categories.map((c) => c.category) };
      if (before.status !== "PUBLISHED" || !countsAsFreeSingle(before)) await assertFreeSingleRoom(tx, finalRow);
    }
    const row = await tx.prediction.update({ where: { id: params.id }, data, include: { categories: true } });
    // Admin approve/publish locks existing paid tags against curation.
    if (action === "APPROVE" || action === "PUBLISH") await protectPaidCategoryTags(tx, params.id);
    if (correction) await tx.jobRun.create({data:{job:"settlement-correction",summary:`Authorized correction ${params.id}`,detail:{actorId:session!.user.id,reason:correctionReason,before:{outcome:before.outcome,home:before.finalHomeScore,away:before.finalAwayScore,settledAt:before.settledAt?.toISOString()??null,evidence:before.marketConfirmation},after:{outcome:row.outcome,home:row.finalHomeScore,away:row.finalAwayScore}}}});
    await recordPredictionEvents(tx, before, row, action);
    return row;
  }).catch((error) => {
    if (error instanceof DuplicateReviewRequired) return error;
    if (error instanceof FreeSingleCapError) return error;
    if (error?.code === "P2025") return null; throw error;
  });
  if (updated instanceof FreeSingleCapError) return NextResponse.json({ error: FREE_SINGLE_CAP_MESSAGE, code: "FREE_SINGLE_CAP_REACHED" }, { status: 409 });
  if (updated instanceof DuplicateReviewRequired) return NextResponse.json({ error: "This match already shows a published FEATURED selection. Review the duplicate from the admin queue before publishing.", needsReview: [updated.review] }, { status: 409 });
  if (!updated) return NextResponse.json({error:"Prediction state changed; reload before retrying"},{status:409});
  // A newly published pick may belong in Genius or Banker: fill them now rather
  // than at the next three-hourly settlement run. Never fails the publish.
  if (action === "PUBLISH") {
    await curateGeniusTips().catch((err) => console.error("[genius] curation after publish failed", err));
    await curateBankerTips().catch((err) => console.error("[banker] curation after publish failed", err));
  }
  return NextResponse.json({ prediction: updated });
}

export async function DELETE(_: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!isAdmin(session?.user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await prisma.prediction.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
