"use node";

import {
  readTestnetContractOpsAccountSequence,
  simulateTestnetContractOpsExtension,
} from "@repo/stellar/contract-ops-extension";
import {
  deriveContractCodeKey,
  deriveContractInstanceKey,
} from "@repo/stellar/contract-ops-ledger-keys";
import {
  getTestnetContractOpsTransaction,
  readTestnetContractOpsTtl,
  submitTestnetContractOpsTransaction,
} from "@repo/stellar/contract-ops-rpc";
import { validateSignedTestnetContractOpsExtension } from "@repo/stellar/transaction-envelope";
import { type Infer, v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import type {
  TestnetContractOpsTtlObservation,
  TestnetContractOpsTtlResult,
} from "@repo/stellar/contract-ops-rpc";

import { internal } from "../_generated/api";
import { action, internalAction, type ActionCtx } from "../_generated/server";
import { getAuthenticatedIdentity } from "../auth/identity";
import { isFreshExtensionBaseline, trackerWasmHash } from "./observations";
import {
  extensionTargetValidator,
  verifiedExtensionObservationValidator,
  verifiedExtensionTargetValidator,
} from "./schema";

const actionResultValidator = v.union(
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("unavailable") }),
  v.object({ status: v.literal("already_tracked"), trackerId: v.id("contractOpsTrackers") }),
  v.object({ status: v.literal("cooldown"), retryAfterMs: v.number() }),
  v.object({ status: v.literal("tracked"), trackerId: v.id("contractOpsTrackers") }),
  v.object({ status: v.literal("refreshed"), trackerId: v.id("contractOpsTrackers") }),
  v.object({
    status: v.literal("unsupported"),
    trackerId: v.optional(v.id("contractOpsTrackers")),
  }),
  v.object({ status: v.literal("stale") }),
);

type ActionResult =
  | { status: "unauthorized" }
  | { status: "unavailable" }
  | { status: "already_tracked"; trackerId: Id<"contractOpsTrackers"> }
  | { status: "cooldown"; retryAfterMs: number }
  | { status: "tracked"; trackerId: Id<"contractOpsTrackers"> }
  | { status: "refreshed"; trackerId: Id<"contractOpsTrackers"> }
  | { status: "unsupported"; trackerId?: Id<"contractOpsTrackers"> }
  | { status: "stale" };

type ClaimedTarget = {
  projectContractId: Id<"projectContracts">;
  contractId: string;
  projectContractUpdatedAt: number;
  claimedAt: number;
};

function authorizationFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    /not authenticated|unauthorized|access required|project is retired|source wallet changed/i.test(
      error.message,
    )
  );
}

function safeReaderOutcome(result: TestnetContractOpsTtlResult) {
  if (!result.ok) return { outcome: "unavailable" as const };
  return { outcome: result.outcome };
}

function storedObservation(observation: TestnetContractOpsTtlObservation | undefined) {
  if (!observation) return undefined;
  return {
    liveUntilLedgerSeq: observation.liveUntilLedgerSeq,
    observedLedger: observation.observedLedger,
    observedAt: observation.observedAt,
    wasmHash: observation.wasmHash,
  };
}

async function observe(contractId: string): Promise<TestnetContractOpsTtlResult> {
  return await readTestnetContractOpsTtl(contractId, {
    rpcUrl: process.env.STELLAR_RPC_URL,
  });
}

const verifyExtensionTargetResultValidator = v.union(
  verifiedExtensionTargetValidator,
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("unavailable") }),
  v.object({ status: v.literal("unsupported") }),
  v.object({ status: v.literal("stale") }),
);

const extensionPreparationReviewValidator = v.object({
  network: v.literal("testnet"),
  contractId: v.string(),
  entryKind: v.union(v.literal("instance"), v.literal("code")),
  sourceAddress: v.string(),
  baseline: verifiedExtensionTargetValidator.fields.baseline,
  extendTo: v.number(),
  simulationLedger: v.number(),
  inclusionFeeStroops: v.number(),
  resourceFeeStroops: v.string(),
  totalFeeStroops: v.number(),
});

const extensionPreparationResultValidator = v.union(
  v.object({
    status: v.literal("prepared"),
    preparationId: v.id("contractOpsExtensionPreparations"),
    preparedHash: v.string(),
    expiresAt: v.number(),
    unsignedXdr: v.string(),
    review: extensionPreparationReviewValidator,
  }),
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("unavailable") }),
  v.object({ status: v.literal("unsupported") }),
  v.object({ status: v.literal("stale") }),
  v.object({ status: v.literal("invalid_target") }),
);

type ExtensionPreparationResult = Infer<typeof extensionPreparationResultValidator>;

const extensionPreparationArgsValidator = extensionTargetValidator
  .pick("projectId", "trackerId", "contractId", "sourceAddress", "network", "entryKind")
  .extend({
    expectedWasmHash: v.optional(v.string()),
    extendTo: v.number(),
  });

const submitExtensionResultValidator = v.union(
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("invalid_envelope") }),
  v.object({ status: v.literal("stale") }),
  v.object({ status: v.literal("expired") }),
  v.object({ status: v.literal("unavailable") }),
  v.object({ status: v.literal("pending"), transactionHash: v.string() }),
  v.object({ status: v.literal("duplicate"), transactionHash: v.string() }),
  v.object({
    status: v.literal("confirmed"),
    transactionHash: v.string(),
    inclusionLedger: v.number(),
    verifiedObservation: v.optional(verifiedExtensionObservationValidator),
  }),
  v.object({
    status: v.literal("failed"),
    transactionHash: v.string(),
    inclusionLedger: v.number(),
  }),
  v.object({ status: v.literal("rejected"), transactionHash: v.string() }),
  v.object({ status: v.literal("unknown"), transactionHash: v.string() }),
  v.object({ status: v.literal("not_sent"), transactionHash: v.string() }),
);

type SubmitExtensionResult = Infer<typeof submitExtensionResultValidator>;
type VerifiedExtensionObservation = Infer<typeof verifiedExtensionObservationValidator>;

function simulationFailureStatus(reason: string) {
  if (reason === "invalid_target") return "invalid_target" as const;
  if (
    reason === "stale_baseline" ||
    reason === "target_not_increased" ||
    reason === "entry_expired" ||
    reason === "ledger_regression" ||
    reason === "expired_during_build" ||
    reason === "expired_during_simulation"
  ) {
    return "stale" as const;
  }
  return "unavailable" as const;
}

/** Prepare a validated, expiring Testnet extension for the member's wallet review. */
export const prepareExtension = action({
  args: extensionPreparationArgsValidator.fields,
  returns: extensionPreparationResultValidator,
  handler: async (ctx, args): Promise<ExtensionPreparationResult> => {
    if ((await getAuthenticatedIdentity(ctx)) === null) return { status: "unauthorized" };
    if (!Number.isSafeInteger(args.extendTo) || args.extendTo < 1 || args.extendTo > 0xffff_ffff) {
      return { status: "invalid_target" };
    }

    let target:
      | Infer<typeof verifiedExtensionTargetValidator>
      | Exclude<VerifyLiveExtensionTargetResult, Infer<typeof verifiedExtensionTargetValidator>>;
    try {
      const targetArgs: ExtensionTargetArgs = {
        projectId: args.projectId,
        trackerId: args.trackerId,
        contractId: args.contractId,
        sourceAddress: args.sourceAddress,
        network: args.network,
        entryKind: args.entryKind,
        expectedWasmHash: args.expectedWasmHash,
      };
      target = await ctx.runAction(
        internal.contract_ops.action.verifyLiveExtensionTarget,
        targetArgs,
      );
    } catch {
      return { status: "unavailable" };
    }
    if (target.status !== "verified") return target;

    let simulation;
    try {
      simulation = await simulateTestnetContractOpsExtension(target, args.extendTo, {
        rpcUrl: process.env.STELLAR_RPC_URL,
      });
    } catch {
      return { status: "unavailable" };
    }
    if (!simulation.ok) return { status: simulationFailureStatus(simulation.reason) };

    const intent = {
      extendTo: simulation.review.extendTo,
      simulationLedger: simulation.review.simulationLedger,
      inclusionFeeStroops: simulation.review.inclusionFeeStroops,
      resourceFeeStroops: simulation.review.resourceFeeStroops,
      totalFeeStroops: simulation.review.totalFeeStroops,
    };
    try {
      const preparationId = await ctx.runMutation(
        internal.contract_ops.action_internal.storeExtensionPreparation,
        {
          target,
          preparedHash: simulation.preparedHash,
          expiresAt: simulation.expiresAt,
          intent,
        },
      );
      return {
        status: "prepared",
        preparationId,
        preparedHash: simulation.preparedHash,
        expiresAt: simulation.expiresAt,
        unsignedXdr: simulation.unsignedXdr,
        review: simulation.review,
      };
    } catch (error) {
      if (authorizationFailure(error)) return { status: "unauthorized" };
      if (
        error instanceof Error &&
        /target unavailable|invalid extension baseline/.test(error.message)
      ) {
        return { status: "stale" };
      }
      return { status: "unavailable" };
    }
  },
});

type ExtensionTargetArgs = {
  projectId: Id<"projects">;
  trackerId: Id<"contractOpsTrackers">;
  contractId: string;
  sourceAddress: string;
  network: "testnet";
  entryKind: "instance" | "code";
  expectedWasmHash?: string;
};

type VerifyLiveExtensionTargetResult = Infer<typeof verifyExtensionTargetResultValidator>;

function verifiedObservation(
  result: TestnetContractOpsTtlResult,
  entryKind: "instance" | "code",
  wasmHash: string,
  now: number,
) {
  if (!result.ok || result.outcome === "unsupported") return null;
  if (
    result.outcome !== "success" &&
    result.outcome !== (entryKind === "instance" ? "instance_only" : "code_only")
  ) {
    return null;
  }

  const observation = entryKind === "instance" ? result.instance : result.code;
  if (
    !observation ||
    observation.wasmHash !== wasmHash ||
    !isFreshExtensionBaseline(observation, now)
  ) {
    return null;
  }
  return observation;
}

/** Verify one tracked entry against a fresh Testnet read for downstream preparation and submission. */
async function verifyLiveTarget(
  ctx: ActionCtx,
  args: ExtensionTargetArgs,
): Promise<VerifyLiveExtensionTargetResult> {
  const targetArgs = {
    projectId: args.projectId,
    trackerId: args.trackerId,
    contractId: args.contractId,
    sourceAddress: args.sourceAddress,
    network: args.network,
    entryKind: args.entryKind,
  };
  const authorized = await ctx.runQuery(
    internal.contract_ops.action_internal.authorizeExtensionTarget,
    targetArgs,
  );
  if (authorized.status !== "authorized") return authorized;

  const expectedWasmHash = trackerWasmHash(authorized);
  if (!expectedWasmHash) return { status: "unavailable" as const };
  if (
    args.expectedWasmHash !== undefined &&
    (!/^[0-9a-f]{64}$/i.test(args.expectedWasmHash) ||
      args.expectedWasmHash.toLowerCase() !== expectedWasmHash)
  ) {
    return { status: "stale" as const };
  }

  let reading: TestnetContractOpsTtlResult;
  try {
    reading = await readTestnetContractOpsTtl(authorized.contractId, {
      rpcUrl: process.env.STELLAR_RPC_URL,
      expectedWasmHash,
    });
  } catch {
    reading = { ok: false, reason: "rpc_unavailable" };
  }

  const current = await ctx.runQuery(
    internal.contract_ops.action_internal.authorizeExtensionTarget,
    {
      ...targetArgs,
      expectedProjectContractUpdatedAt: authorized.projectContractUpdatedAt,
    },
  );
  if (current.status === "unauthorized") return current;
  if (current.status !== "authorized") return { status: "stale" as const };

  const currentWasmHash = trackerWasmHash(current);
  if (currentWasmHash !== expectedWasmHash) return { status: "stale" as const };
  if (reading.ok && reading.outcome === "unsupported") {
    return { status: "unsupported" as const };
  }

  const observation = verifiedObservation(reading, args.entryKind, expectedWasmHash, Date.now());
  if (!observation) return { status: "unavailable" as const };

  const latestTrackedLedger = Math.max(
    current.lastGoodInstance?.observedLedger ?? 0,
    current.lastGoodCode?.observedLedger ?? 0,
  );
  if (observation.observedLedger < latestTrackedLedger) return { status: "stale" as const };

  const ledgerKeyXdr =
    args.entryKind === "instance"
      ? deriveContractInstanceKey(authorized.contractId).toXDR("base64")
      : deriveContractCodeKey(expectedWasmHash).toXDR("base64");
  return {
    status: "verified" as const,
    projectId: authorized.projectId,
    trackerId: authorized.trackerId,
    projectContractId: authorized.projectContractId,
    projectContractUpdatedAt: authorized.projectContractUpdatedAt,
    contractId: authorized.contractId,
    sourceAddress: authorized.sourceAddress,
    network: authorized.network,
    entryKind: authorized.entryKind,
    ledgerKeyXdr,
    baseline: {
      liveUntilLedgerSeq: observation.liveUntilLedgerSeq,
      observedLedger: observation.observedLedger,
      observedAt: observation.observedAt,
      remainingLedgers: observation.remainingLedgers,
      wasmHash: observation.wasmHash,
    },
  };
}

export const verifyLiveExtensionTarget = internalAction({
  args: {
    projectId: v.id("projects"),
    trackerId: v.id("contractOpsTrackers"),
    contractId: v.string(),
    sourceAddress: v.string(),
    network: v.literal("testnet"),
    entryKind: v.union(v.literal("instance"), v.literal("code")),
    expectedWasmHash: v.optional(v.string()),
  },
  returns: verifyExtensionTargetResultValidator,
  handler: verifyLiveTarget,
});

const SCHEDULED_BATCH_SIZE = 12;
const SCHEDULED_CONCURRENCY = 3;
type ScheduledRunCounts = {
  selected: number;
  completed: number;
  partialOrUnavailable: number;
  skipped: number;
  failed: number;
};

export const runScheduledChecks = internalAction({
  args: {},
  returns: v.object({
    selected: v.number(),
    completed: v.number(),
    partialOrUnavailable: v.number(),
    skipped: v.number(),
    failed: v.number(),
  }),
  handler: async (ctx): Promise<ScheduledRunCounts> => {
    const counts: ScheduledRunCounts = {
      selected: 0,
      completed: 0,
      partialOrUnavailable: 0,
      skipped: 0,
      failed: 0,
    };
    const startedAtUtc = new Date().toISOString();
    const startedAt = performance.now();
    let status: "completed" | "failed" = "failed";

    try {
      await ctx.runMutation(internal.contract_ops.mutation.enrollLegacyTrackers, {});
      const trackerIds: Id<"contractOpsTrackers">[] = await ctx.runQuery(
        internal.contract_ops.action_internal.selectDueTrackers,
        { now: Date.now(), limit: SCHEDULED_BATCH_SIZE },
      );
      counts.selected = trackerIds.length;

      for (let offset = 0; offset < trackerIds.length; offset += SCHEDULED_CONCURRENCY) {
        const results = await Promise.all(
          trackerIds.slice(offset, offset + SCHEDULED_CONCURRENCY).map(async (trackerId) => {
            try {
              const claim = await ctx.runMutation(
                internal.contract_ops.action_internal.claimScheduledRefresh,
                { trackerId },
              );
              if (claim.status !== "claimed") {
                return { status: claim.status === "busy" ? "skipped" : claim.status } as const;
              }

              let reading: TestnetContractOpsTtlResult;
              try {
                reading = await observe(claim.contractId);
              } catch {
                reading = { ok: false, reason: "rpc_unavailable" };
              }
              const completed = await ctx.runMutation(
                internal.contract_ops.action_internal.completeRefresh,
                {
                  trackerId: claim.trackerId,
                  leaseToken: claim.leaseToken,
                  outcome: safeReaderOutcome(reading).outcome,
                  instance: reading.ok ? storedObservation(reading.instance) : undefined,
                  code: reading.ok ? storedObservation(reading.code) : undefined,
                },
              );
              if (completed.status === "stale") return { status: "skipped" } as const;
              return {
                status: "completed",
                partialOrUnavailable: !reading.ok || reading.outcome !== "success",
              } as const;
            } catch {
              return { status: "failed" } as const;
            }
          }),
        );

        for (const result of results) {
          if (result.status === "completed") {
            counts.completed += 1;
            if (result.partialOrUnavailable) counts.partialOrUnavailable += 1;
          } else if (result.status === "failed") {
            counts.failed += 1;
          } else {
            counts.skipped += 1;
          }
        }
      }

      status = "completed";
      return counts;
    } finally {
      console.info("contract_ops_scheduled_check", {
        startedAtUtc,
        durationMs: Math.round(performance.now() - startedAt),
        status,
        ...counts,
      });
    }
  },
});

export const startTracking = action({
  args: {
    projectId: v.id("projects"),
    projectContractId: v.id("projectContracts"),
  },
  returns: actionResultValidator,
  handler: async (ctx, args): Promise<ActionResult> => {
    if ((await getAuthenticatedIdentity(ctx)) === null) return { status: "unauthorized" };
    let claim;
    try {
      claim = await ctx.runMutation(internal.contract_ops.action_internal.claimStart, args);
    } catch (error) {
      return { status: authorizationFailure(error) ? "unauthorized" : "unavailable" };
    }
    if (claim.status !== "claimed") return claim;
    if (claim.mode !== "start") return { status: "unavailable" };

    const target: ClaimedTarget = {
      projectContractId: claim.projectContractId,
      contractId: claim.contractId,
      projectContractUpdatedAt: claim.projectContractUpdatedAt,
      claimedAt: claim.claimedAt,
    };
    const reading = await observe(target.contractId);
    if (!reading.ok || reading.outcome === "unsupported")
      return { status: reading.ok ? "unsupported" : "unavailable" };
    if (reading.outcome === "unavailable" && !reading.verifiedWasmInstance) {
      return { status: "unavailable" };
    }

    const completed = await ctx.runMutation(internal.contract_ops.action_internal.completeStart, {
      projectId: args.projectId,
      ...target,
      outcome: safeReaderOutcome(reading).outcome,
      instance: storedObservation(reading.instance),
      code: storedObservation(reading.code),
    });
    if (completed.status === "stale") return { status: "stale" };
    return { status: "tracked", trackerId: completed.trackerId };
  },
});

export const refresh = action({
  args: {
    projectId: v.id("projects"),
    trackerId: v.id("contractOpsTrackers"),
  },
  returns: actionResultValidator,
  handler: async (ctx, args): Promise<ActionResult> => {
    if ((await getAuthenticatedIdentity(ctx)) === null) return { status: "unauthorized" };
    let claim;
    try {
      claim = await ctx.runMutation(internal.contract_ops.action_internal.claimRefreshAction, args);
    } catch (error) {
      return { status: authorizationFailure(error) ? "unauthorized" : "unavailable" };
    }
    if (claim.status !== "claimed") return claim;
    if (claim.mode !== "refresh" || !claim.leaseToken) return { status: "unavailable" };
    const target: ClaimedTarget = {
      projectContractId: claim.projectContractId,
      contractId: claim.contractId,
      projectContractUpdatedAt: claim.projectContractUpdatedAt,
      claimedAt: claim.claimedAt,
    };
    const reading = await observe(target.contractId);
    const completed = await ctx.runMutation(internal.contract_ops.action_internal.completeRefresh, {
      trackerId: claim.trackerId,
      leaseToken: claim.leaseToken,
      outcome: safeReaderOutcome(reading).outcome,
      instance: reading.ok ? storedObservation(reading.instance) : undefined,
      code: reading.ok ? storedObservation(reading.code) : undefined,
    });
    if (completed.status === "stale") return { status: "stale" };
    if (reading.ok && reading.outcome === "unsupported") {
      return { status: "unsupported", trackerId: completed.trackerId };
    }
    return { status: "refreshed", trackerId: completed.trackerId };
  },
});

function submissionResponse(
  status: "pending" | "duplicate" | "confirmed" | "failed" | "rejected" | "unknown" | "not_sent",
  transactionHash: string,
  inclusionLedger?: number,
  verifiedTtl?: VerifiedExtensionObservation,
): SubmitExtensionResult {
  if ((status === "confirmed" || status === "failed") && inclusionLedger !== undefined) {
    return {
      status,
      transactionHash,
      inclusionLedger,
      ...(status === "confirmed" && verifiedTtl ? { verifiedObservation: verifiedTtl } : {}),
    };
  }
  if (status === "confirmed" || status === "failed") return { status: "unknown", transactionHash };
  return { status, transactionHash };
}

async function verifyConfirmedExtension(
  ctx: ActionCtx,
  projectId: Id<"projects">,
  preparationId: Id<"contractOpsExtensionPreparations">,
): Promise<
  | { status: "verified"; observation: VerifiedExtensionObservation }
  | { status: "pending" }
  | { status: "unauthorized" }
> {
  let receipt;
  try {
    receipt = await ctx.runQuery(internal.contract_ops.action_internal.getExtensionReceipt, {
      projectId,
      preparationId,
    });
  } catch {
    return { status: "pending" };
  }
  if (receipt.status === "unauthorized") return { status: "unauthorized" };
  if (
    receipt.status !== "authorized" ||
    receipt.submissionStatus !== "confirmed" ||
    receipt.inclusionLedger === undefined
  ) {
    return { status: "pending" };
  }
  const expectedKey =
    receipt.entryKind === "instance"
      ? deriveContractInstanceKey(receipt.contractId)
      : deriveContractCodeKey(receipt.baseline.wasmHash);
  if (receipt.ledgerKeyXdr !== expectedKey.toXDR("base64")) return { status: "pending" };

  let observation = receipt.verifiedObservation;
  if (!observation) {
    let reading: TestnetContractOpsTtlResult;
    try {
      reading = await readTestnetContractOpsTtl(receipt.contractId, {
        rpcUrl: process.env.STELLAR_RPC_URL,
        expectedWasmHash: receipt.baseline.wasmHash,
      });
    } catch {
      return { status: "pending" };
    }
    const observed = verifiedObservation(
      reading,
      receipt.entryKind,
      receipt.baseline.wasmHash,
      Date.now(),
    );
    if (
      !observed ||
      observed.observedLedger < receipt.inclusionLedger ||
      observed.liveUntilLedgerSeq <= receipt.baseline.liveUntilLedgerSeq
    ) {
      return { status: "pending" };
    }
    observation = observed;
  }

  try {
    const saved = await ctx.runMutation(
      internal.contract_ops.action_internal.saveExtensionVerification,
      {
        projectId,
        preparationId,
        preparedHash: receipt.preparedHash,
        inclusionLedger: receipt.inclusionLedger,
        observation,
      },
    );
    if (saved.status === "unauthorized") return { status: "unauthorized" };
    return saved.status === "saved"
      ? { status: "verified", observation: saved.observation }
      : { status: "pending" };
  } catch (error) {
    return authorizationFailure(error) ? { status: "unauthorized" } : { status: "pending" };
  }
}

/** Validate, claim and submit one wallet-signed extension, with hash-based timeout recovery. */
export const submitExtension = action({
  args: {
    projectId: v.id("projects"),
    preparationId: v.id("contractOpsExtensionPreparations"),
    signedXdr: v.string(),
  },
  returns: submitExtensionResultValidator,
  handler: async (ctx, args): Promise<SubmitExtensionResult> => {
    if ((await getAuthenticatedIdentity(ctx)) === null) return { status: "unauthorized" };

    let preparation;
    try {
      preparation = await ctx.runQuery(
        internal.contract_ops.action_internal.getExtensionSubmission,
        { projectId: args.projectId, preparationId: args.preparationId },
      );
    } catch {
      return { status: "unavailable" };
    }
    if (preparation.status !== "authorized") return preparation;

    if (preparation.claimedAt !== undefined) {
      const saved = submissionResponse(
        preparation.submissionStatus ?? "unknown",
        preparation.preparedHash,
        preparation.inclusionLedger,
        preparation.verifiedObservation,
      );
      if (saved.status !== "confirmed" || saved.verifiedObservation) return saved;
      const verification = await verifyConfirmedExtension(ctx, args.projectId, args.preparationId);
      if (verification.status === "unauthorized") return { status: "unauthorized" };
      return submissionResponse(
        "confirmed",
        saved.transactionHash,
        saved.inclusionLedger,
        verification.status === "verified" ? verification.observation : undefined,
      );
    }
    if (preparation.expiresAt <= Date.now()) return { status: "expired" };
    if (!preparation.intent) return { status: "unavailable" };
    const intent = preparation.intent;

    let envelopeFacts;
    try {
      envelopeFacts = validateSignedTestnetContractOpsExtension(args.signedXdr, {
        sourceAddress: preparation.sourceAddress,
        preparedHash: preparation.preparedHash,
      });
    } catch {
      return { status: "invalid_envelope" };
    }

    const targetArgs: ExtensionTargetArgs = {
      projectId: preparation.projectId,
      trackerId: preparation.trackerId,
      contractId: preparation.contractId,
      sourceAddress: preparation.sourceAddress,
      network: "testnet",
      entryKind: preparation.entryKind,
      expectedWasmHash: preparation.baseline.wasmHash,
    };
    const fresh = await verifyLiveTarget(ctx, targetArgs);
    if (fresh.status === "unauthorized") return fresh;
    if (fresh.status !== "verified") {
      return fresh.status === "stale" || fresh.status === "unsupported"
        ? { status: "stale" }
        : { status: "unavailable" };
    }
    if (
      fresh.ledgerKeyXdr !== preparation.ledgerKeyXdr ||
      fresh.baseline.wasmHash !== preparation.baseline.wasmHash ||
      fresh.baseline.liveUntilLedgerSeq !== preparation.baseline.liveUntilLedgerSeq ||
      fresh.baseline.observedLedger < intent.simulationLedger ||
      fresh.baseline.observedLedger >= fresh.baseline.liveUntilLedgerSeq
    ) {
      return { status: "stale" };
    }

    const account = await readTestnetContractOpsAccountSequence(preparation.sourceAddress, {
      rpcUrl: process.env.STELLAR_RPC_URL,
    });
    if (!account.ok) {
      return account.reason === "invalid_sequence"
        ? { status: "stale" }
        : { status: "unavailable" };
    }
    if (
      account.latestLedger < fresh.baseline.observedLedger ||
      account.latestLedger < intent.simulationLedger ||
      BigInt(envelopeFacts.sequence) !== BigInt(account.sequence) + 1n
    ) {
      return { status: "stale" };
    }

    let claimed: boolean;
    try {
      claimed = await ctx.runMutation(
        internal.contract_ops.action_internal.claimExtensionPreparation,
        {
          projectId: preparation.projectId,
          preparationId: args.preparationId,
          preparedHash: preparation.preparedHash,
        },
      );
    } catch (error) {
      return authorizationFailure(error) ? { status: "unauthorized" } : { status: "stale" };
    }
    if (!claimed) {
      const latest = await ctx.runQuery(
        internal.contract_ops.action_internal.getExtensionSubmission,
        { projectId: args.projectId, preparationId: args.preparationId },
      );
      if (latest.status !== "authorized") return latest;
      return submissionResponse(
        latest.submissionStatus ?? "unknown",
        latest.preparedHash,
        latest.inclusionLedger,
        latest.verifiedObservation,
      );
    }

    const submission = await submitTestnetContractOpsTransaction(
      args.signedXdr,
      preparation.preparedHash,
      {
        rpcUrl: process.env.STELLAR_RPC_URL,
        receiptExpectation: {
          sourceAddress: preparation.sourceAddress,
          minimumLedger: preparation.intent.simulationLedger,
        },
        authorizeSend: async () => {
          try {
            const current = await ctx.runQuery(
              internal.contract_ops.action_internal.getExtensionSubmission,
              {
                projectId: args.projectId,
                preparationId: args.preparationId,
                requireCurrentTarget: true,
              },
            );
            if (
              current.status !== "authorized" ||
              current.claimedAt === undefined ||
              current.expiresAt <= Date.now() ||
              current.preparedHash !== preparation.preparedHash
            ) {
              return false;
            }

            const latestTarget = await verifyLiveTarget(ctx, targetArgs);
            if (
              latestTarget.status !== "verified" ||
              latestTarget.ledgerKeyXdr !== preparation.ledgerKeyXdr ||
              latestTarget.baseline.wasmHash !== preparation.baseline.wasmHash ||
              latestTarget.baseline.liveUntilLedgerSeq !==
                preparation.baseline.liveUntilLedgerSeq ||
              latestTarget.baseline.observedLedger < intent.simulationLedger ||
              latestTarget.baseline.observedLedger >= latestTarget.baseline.liveUntilLedgerSeq
            ) {
              return false;
            }

            const latestAccount = await readTestnetContractOpsAccountSequence(
              preparation.sourceAddress,
              { rpcUrl: process.env.STELLAR_RPC_URL },
            );
            if (
              !latestAccount.ok ||
              latestAccount.latestLedger < latestTarget.baseline.observedLedger ||
              latestAccount.latestLedger < intent.simulationLedger ||
              BigInt(envelopeFacts.sequence) !== BigInt(latestAccount.sequence) + 1n
            ) {
              return false;
            }

            const finalAuthorization = await ctx.runQuery(
              internal.contract_ops.action_internal.getExtensionSubmission,
              {
                projectId: args.projectId,
                preparationId: args.preparationId,
                requireCurrentTarget: true,
              },
            );
            return (
              finalAuthorization.status === "authorized" &&
              finalAuthorization.claimedAt !== undefined &&
              finalAuthorization.expiresAt > Date.now() &&
              finalAuthorization.preparedHash === preparation.preparedHash
            );
          } catch {
            return false;
          }
        },
      },
    );
    try {
      const status = await ctx.runMutation(
        internal.contract_ops.action_internal.recordExtensionSubmission,
        {
          projectId: preparation.projectId,
          preparationId: args.preparationId,
          preparedHash: preparation.preparedHash,
          status: submission.status,
          ...(submission.inclusionLedger !== undefined
            ? { inclusionLedger: submission.inclusionLedger }
            : {}),
        },
      );
      if (status.status !== "confirmed") {
        return submissionResponse(status.status, preparation.preparedHash, status.inclusionLedger);
      }
      const verification = await verifyConfirmedExtension(ctx, args.projectId, args.preparationId);
      if (verification.status === "unauthorized") return { status: "unauthorized" };
      return submissionResponse(
        "confirmed",
        preparation.preparedHash,
        status.inclusionLedger,
        verification.status === "verified" ? verification.observation : undefined,
      );
    } catch (error) {
      return authorizationFailure(error)
        ? { status: "unauthorized" }
        : submissionResponse("unknown", preparation.preparedHash);
    }
  },
});

/** Resume hash-based receipt reconciliation for a claimed extension without another send. */
export const reconcileExtension = action({
  args: {
    projectId: v.id("projects"),
    preparationId: v.id("contractOpsExtensionPreparations"),
  },
  returns: submitExtensionResultValidator,
  handler: async (ctx, args): Promise<SubmitExtensionResult> => {
    if ((await getAuthenticatedIdentity(ctx)) === null) return { status: "unauthorized" };
    let receipt;
    try {
      receipt = await ctx.runQuery(internal.contract_ops.action_internal.getExtensionReceipt, args);
    } catch {
      return { status: "unavailable" };
    }
    if (receipt.status !== "authorized") return receipt;

    const savedStatus = receipt.submissionStatus;
    if (savedStatus === "confirmed") {
      const verification = await verifyConfirmedExtension(ctx, args.projectId, args.preparationId);
      if (verification.status === "unauthorized") return { status: "unauthorized" };
      return submissionResponse(
        "confirmed",
        receipt.preparedHash,
        receipt.inclusionLedger,
        verification.status === "verified" ? verification.observation : undefined,
      );
    }
    if (savedStatus === "failed") {
      return submissionResponse(savedStatus, receipt.preparedHash, receipt.inclusionLedger);
    }
    if (savedStatus === "rejected" || savedStatus === "not_sent") {
      return submissionResponse(savedStatus, receipt.preparedHash);
    }

    const lookup = await getTestnetContractOpsTransaction(
      receipt.preparedHash,
      {
        sourceAddress: receipt.sourceAddress,
        minimumLedger: receipt.simulationLedger ?? receipt.baseline.observedLedger,
      },
      { rpcUrl: process.env.STELLAR_RPC_URL },
    );
    if (lookup.status !== "confirmed" && lookup.status !== "failed") {
      return submissionResponse(savedStatus ?? "unknown", receipt.preparedHash);
    }

    try {
      const saved = await ctx.runMutation(
        internal.contract_ops.action_internal.recordExtensionSubmission,
        {
          projectId: args.projectId,
          preparationId: args.preparationId,
          preparedHash: receipt.preparedHash,
          status: lookup.status,
          inclusionLedger: lookup.inclusionLedger,
        },
      );
      if (saved.status !== "confirmed") {
        return submissionResponse(saved.status, receipt.preparedHash, saved.inclusionLedger);
      }
      const verification = await verifyConfirmedExtension(ctx, args.projectId, args.preparationId);
      if (verification.status === "unauthorized") return { status: "unauthorized" };
      return submissionResponse(
        "confirmed",
        receipt.preparedHash,
        saved.inclusionLedger,
        verification.status === "verified" ? verification.observation : undefined,
      );
    } catch (error) {
      return authorizationFailure(error)
        ? { status: "unauthorized" }
        : submissionResponse("unknown", receipt.preparedHash);
    }
  },
});
