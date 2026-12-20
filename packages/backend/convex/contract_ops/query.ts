import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";

import { query } from "../_generated/server";
import { requireProjectRole } from "../playground_projects/helpers";
import { contractOpsAttemptOutcomeValidator, contractOpsObservationValidator } from "./schema";

const MAX_TRACKERS_PER_PAGE = 100;

const contractOpsTrackerProjectionValidator = v.object({
  trackerId: v.id("contractOpsTrackers"),
  projectContractId: v.id("projectContracts"),
  contractId: v.string(),
  network: v.literal("testnet"),
  latestAttempt: v.optional(
    v.object({
      outcome: contractOpsAttemptOutcomeValidator,
      attemptedAt: v.number(),
    }),
  ),
  lastGoodInstance: v.optional(contractOpsObservationValidator),
  lastGoodCode: v.optional(contractOpsObservationValidator),
});

const contractOpsWarningSettingsValidator = v.object({
  thresholdLedgers: v.union(v.number(), v.null()),
  revision: v.number(),
});

export const getWarningSettings = query({
  args: { projectId: v.id("projects") },
  returns: contractOpsWarningSettingsValidator,
  handler: async (ctx, args) => {
    try {
      const { project } = await requireProjectRole(ctx, args.projectId, "viewer");
      const policy = project.contractOpsWarningPolicy;
      return {
        thresholdLedgers: policy?.thresholdLedgers ?? null,
        revision: policy?.revision ?? 0,
      };
    } catch {
      throw new Error("Project unavailable");
    }
  },
});

export const listByProject = query({
  args: {
    projectId: v.id("projects"),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(contractOpsTrackerProjectionValidator),
  handler: async (ctx, args) => {
    try {
      await requireProjectRole(ctx, args.projectId, "viewer");
    } catch {
      throw new Error("Project unavailable");
    }

    const { numItems } = args.paginationOpts;
    if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_TRACKERS_PER_PAGE) {
      throw new Error(`Page size must be between 1 and ${MAX_TRACKERS_PER_PAGE}`);
    }

    const page = await ctx.db
      .query("contractOpsTrackers")
      .withIndex("by_project_id_and_contract_id", (q) => q.eq("projectId", args.projectId))
      .order("asc")
      .paginate(args.paginationOpts);

    return {
      ...page,
      page: page.page.map((tracker) => ({
        trackerId: tracker._id,
        projectContractId: tracker.projectContractId,
        contractId: tracker.contractId,
        network: tracker.network,
        latestAttempt: tracker.latestAttempt,
        lastGoodInstance: tracker.lastGoodInstance,
        lastGoodCode: tracker.lastGoodCode,
      })),
    };
  },
});
