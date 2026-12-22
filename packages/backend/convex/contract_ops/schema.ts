import { defineTable } from "convex/server";
import { v } from "convex/values";

export const contractOpsObservationValidator = v.object({
  liveUntilLedgerSeq: v.number(),
  observedLedger: v.number(),
  observedAt: v.number(),
  wasmHash: v.string(),
});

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
  createdAt: v.number(),
  updatedAt: v.number(),
  nextCheckAt: v.optional(v.number()),
})
  .index("by_project_id_and_contract_id", ["projectId", "contractId"])
  .index("by_next_check_at", ["nextCheckAt"]);

export default contractOpsTracker;
