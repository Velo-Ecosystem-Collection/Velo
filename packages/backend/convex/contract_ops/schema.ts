import { defineTable } from "convex/server";
import { v } from "convex/values";

const contractOpsObservation = v.object({
  liveUntilLedgerSeq: v.number(),
  observedLedger: v.number(),
  observedAt: v.number(),
  wasmHash: v.string(),
});

const contractOpsAttemptOutcome = v.union(
  v.literal("success"),
  v.literal("instance_only"),
  v.literal("code_only"),
  v.literal("unavailable"),
  v.literal("unsupported"),
);

const contractOpsTracker = defineTable({
  projectId: v.id("projects"),
  projectContractId: v.id("projectContracts"),
  contractId: v.string(),
  network: v.literal("testnet"),
  latestAttempt: v.optional(
    v.object({
      outcome: contractOpsAttemptOutcome,
      attemptedAt: v.number(),
    }),
  ),
  lastGoodInstance: v.optional(contractOpsObservation),
  lastGoodCode: v.optional(contractOpsObservation),
  createdAt: v.number(),
  updatedAt: v.number(),
}).index("by_project_id_and_contract_id", ["projectId", "contractId"]);

export default contractOpsTracker;
