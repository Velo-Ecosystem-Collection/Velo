import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";

import { query } from "../_generated/server";
import { requireProjectRole } from "../playground_projects/helpers";
import { CONTRACT_OPS_FRESHNESS_MS, getContractOpsObservationStatus } from "./observations";
import {
  contractOpsAttemptOutcomeValidator,
  contractOpsObservationValidator,
  contractOpsWarningSettingsValidator,
  extensionBaselineValidator,
  extensionPreparationIntentValidator,
  verifiedExtensionObservationValidator,
} from "./schema";

const MAX_TRACKERS_PER_PAGE = 100;
const MAX_EXTENSION_RECEIPTS_PER_PAGE = 100;

const extensionReceiptStatusValidator = v.union(
  v.literal("pending"),
  v.literal("duplicate"),
  v.literal("confirmed"),
  v.literal("failed"),
  v.literal("rejected"),
  v.literal("unknown"),
  v.literal("not_sent"),
);

const extensionReceiptProjectionValidator = v.object({
  preparationId: v.id("contractOpsExtensionPreparations"),
  trackerId: v.id("contractOpsTrackers"),
  contractId: v.string(),
  network: v.literal("testnet"),
  entryKind: v.union(v.literal("instance"), v.literal("code")),
  transactionHash: v.string(),
  status: extensionReceiptStatusValidator,
  baseline: extensionBaselineValidator,
  intent: v.optional(extensionPreparationIntentValidator),
  inclusionLedger: v.optional(v.number()),
  verifiedObservation: v.optional(verifiedExtensionObservationValidator),
});

const contractOpsTrackerProjectionValidator = v.object({
  trackerId: v.id("contractOpsTrackers"),
  projectContractId: v.id("projectContracts"),
  contractId: v.string(),
  network: v.literal("testnet"),
  linkEligible: v.boolean(),
  warningEvaluationPending: v.boolean(),
  warnings: v.object({
    instance: v.optional(
      v.object({
        state: v.literal("active"),
        firstLowAt: v.number(),
        lastLowAt: v.number(),
        currentUntil: v.number(),
      }),
    ),
    code: v.optional(
      v.object({
        state: v.literal("active"),
        firstLowAt: v.number(),
        lastLowAt: v.number(),
        currentUntil: v.number(),
      }),
    ),
  }),
  latestAttempt: v.optional(
    v.object({
      outcome: contractOpsAttemptOutcomeValidator,
      attemptedAt: v.number(),
    }),
  ),
  lastGoodInstance: v.optional(contractOpsObservationValidator),
  lastGoodCode: v.optional(contractOpsObservationValidator),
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
    const project = await (async () => {
      try {
        return (await requireProjectRole(ctx, args.projectId, "viewer")).project;
      } catch {
        throw new Error("Project unavailable");
      }
    })();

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
      page: await Promise.all(
        page.page.map(async (tracker) => {
          const link = await ctx.db.get("projectContracts", tracker.projectContractId);
          const linkEligible =
            link !== null &&
            link.projectId === tracker.projectId &&
            link.contractId === tracker.contractId &&
            link.status === "active";
          const policy = project.contractOpsWarningPolicy;
          const thresholdLedgers = policy?.thresholdLedgers ?? null;
          const policyRevision = policy?.revision ?? 0;
          const warningEvaluation = tracker.warningEvaluation;
          const warningEvaluationPending =
            linkEligible &&
            thresholdLedgers !== null &&
            warningEvaluation?.policyRevision !== policyRevision;

          function projectWarning(
            entry: "instance" | "code",
            observation: typeof tracker.lastGoodInstance,
          ) {
            const slot = warningEvaluation?.[entry];
            if (
              !linkEligible ||
              thresholdLedgers === null ||
              warningEvaluation?.policyRevision !== policyRevision ||
              slot?.policyRevision !== policyRevision ||
              slot.state !== "active" ||
              !observation ||
              !tracker.latestAttempt ||
              getContractOpsObservationStatus(
                entry,
                observation,
                tracker.latestAttempt.outcome,
                observation.observedAt,
                thresholdLedgers,
              ) !== "low_ttl"
            ) {
              return undefined;
            }

            return {
              state: "active" as const,
              firstLowAt: slot.firstLowAt,
              lastLowAt: slot.lastLowAt,
              currentUntil: observation.observedAt + CONTRACT_OPS_FRESHNESS_MS,
            };
          }

          return {
            trackerId: tracker._id,
            projectContractId: tracker.projectContractId,
            contractId: tracker.contractId,
            network: tracker.network,
            linkEligible,
            warningEvaluationPending,
            warnings: {
              instance: projectWarning("instance", tracker.lastGoodInstance),
              code: projectWarning("code", tracker.lastGoodCode),
            },
            latestAttempt: tracker.latestAttempt,
            lastGoodInstance: tracker.lastGoodInstance,
            lastGoodCode: tracker.lastGoodCode,
          };
        }),
      ),
    };
  },
});

export const listExtensionReceiptsByProject = query({
  args: {
    projectId: v.id("projects"),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(extensionReceiptProjectionValidator),
  handler: async (ctx, args) => {
    try {
      await requireProjectRole(ctx, args.projectId, "viewer");
    } catch {
      throw new Error("Project unavailable");
    }

    const { numItems } = args.paginationOpts;
    if (!Number.isInteger(numItems) || numItems < 1 || numItems > MAX_EXTENSION_RECEIPTS_PER_PAGE) {
      throw new Error(`Page size must be between 1 and ${MAX_EXTENSION_RECEIPTS_PER_PAGE}`);
    }

    const page = await ctx.db
      .query("contractOpsExtensionPreparations")
      .withIndex("by_project_id_and_claimed_at", (q) =>
        q.eq("projectId", args.projectId).gt("claimedAt", undefined),
      )
      .order("desc")
      .paginate(args.paginationOpts);

    return {
      ...page,
      page: page.page.map((preparation) => ({
        preparationId: preparation._id,
        trackerId: preparation.trackerId,
        contractId: preparation.contractId,
        network: preparation.network,
        entryKind: preparation.entryKind,
        transactionHash: preparation.preparedHash,
        status: preparation.submissionStatus ?? "unknown",
        baseline: preparation.baseline,
        ...(preparation.intent ? { intent: preparation.intent } : {}),
        ...((preparation.submissionStatus === "confirmed" ||
          preparation.submissionStatus === "failed") &&
        preparation.inclusionLedger !== undefined
          ? { inclusionLedger: preparation.inclusionLedger }
          : {}),
        ...(preparation.submissionStatus === "confirmed" && preparation.verifiedObservation
          ? { verifiedObservation: preparation.verifiedObservation }
          : {}),
      })),
    };
  },
});
