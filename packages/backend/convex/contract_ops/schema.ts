import { defineTable } from "convex/server";
import { v } from "convex/values";

export const contractOpsObservationValidator = v.object({
  liveUntilLedgerSeq: v.number(),
  observedLedger: v.number(),
  observedAt: v.number(),
  wasmHash: v.string(),
});

export const verifiedExtensionObservationValidator = contractOpsObservationValidator.extend({
  remainingLedgers: v.number(),
});

export const extensionBaselineValidator = contractOpsObservationValidator.extend({
  remainingLedgers: v.number(),
});

export const extensionTargetValidator = v.object({
  projectId: v.id("projects"),
  trackerId: v.id("contractOpsTrackers"),
  projectContractId: v.id("projectContracts"),
  projectContractUpdatedAt: v.number(),
  contractId: v.string(),
  sourceAddress: v.string(),
  network: v.literal("testnet"),
  entryKind: v.union(v.literal("instance"), v.literal("code")),
  ledgerKeyXdr: v.string(),
  baseline: extensionBaselineValidator,
});

export const verifiedExtensionTargetValidator = extensionTargetValidator.extend({
  status: v.literal("verified"),
});

export const extensionPreparationIntentValidator = v.object({
  extendTo: v.number(),
  simulationLedger: v.number(),
  inclusionFeeStroops: v.number(),
  resourceFeeStroops: v.string(),
  totalFeeStroops: v.number(),
});

export const contractOpsExtensionPreparations = defineTable(
  extensionTargetValidator.extend({
    preparedHash: v.string(),
    expiresAt: v.number(),
    intent: v.optional(extensionPreparationIntentValidator),
    claimedAt: v.optional(v.number()),
    submissionStatus: v.optional(
      v.union(
        v.literal("pending"),
        v.literal("duplicate"),
        v.literal("confirmed"),
        v.literal("failed"),
        v.literal("rejected"),
        v.literal("unknown"),
        v.literal("not_sent"),
      ),
    ),
    submissionUpdatedAt: v.optional(v.number()),
    inclusionLedger: v.optional(v.number()),
    verifiedObservation: v.optional(verifiedExtensionObservationValidator),
  }),
)
  .index("by_prepared_hash", ["preparedHash"])
  .index("by_project_id_and_tracker_id", ["projectId", "trackerId"])
  .index("by_project_id_and_claimed_at", ["projectId", "claimedAt"])
  .index("by_project_tracker_submission_status_and_claimed_at", [
    "projectId",
    "trackerId",
    "submissionStatus",
    "claimedAt",
  ]);

export const contractOpsAttemptOutcomeValidator = v.union(
  v.literal("success"),
  v.literal("instance_only"),
  v.literal("code_only"),
  v.literal("unavailable"),
  v.literal("unsupported"),
);

export const contractOpsWarningSettingsValidator = v.object({
  thresholdLedgers: v.union(v.number(), v.null()),
  revision: v.number(),
});

export const contractOpsWarningSlotValidator = v.object({
  policyRevision: v.number(),
  state: v.union(v.literal("active"), v.literal("suspended"), v.literal("resolved")),
  firstLowAt: v.number(),
  lastLowAt: v.number(),
  suspendedAt: v.optional(v.number()),
  resolvedAt: v.optional(v.number()),
});

export const contractOpsWarningEvaluationValidator = v.object({
  policyRevision: v.number(),
  instance: v.optional(contractOpsWarningSlotValidator),
  code: v.optional(contractOpsWarningSlotValidator),
});

const contractOpsTracker = defineTable({
  projectId: v.id("projects"),
  projectContractId: v.id("projectContracts"),
  contractId: v.string(),
  network: v.literal("testnet"),
  latestAttempt: v.optional(
    v.object({
      outcome: contractOpsAttemptOutcomeValidator,
      attemptedAt: v.number(),
    }),
  ),
  consecutiveUnavailable: v.optional(v.number()),
  refreshLease: v.optional(
    v.object({
      token: v.string(),
      source: v.union(v.literal("manual"), v.literal("scheduled")),
      claimedAt: v.number(),
      expiresAt: v.number(),
      projectContractUpdatedAt: v.number(),
    }),
  ),
  lastGoodInstance: v.optional(contractOpsObservationValidator),
  lastGoodCode: v.optional(contractOpsObservationValidator),
  warningEvaluation: v.optional(contractOpsWarningEvaluationValidator),
  createdAt: v.number(),
  updatedAt: v.number(),
  nextCheckAt: v.optional(v.number()),
})
  .index("by_project_id_and_contract_id", ["projectId", "contractId"])
  .index("by_next_check_at", ["nextCheckAt"]);

export default contractOpsTracker;
