"use node";

import {
  deriveContractCodeKey,
  deriveContractInstanceKey,
} from "@repo/stellar/contract-ops-ledger-keys";
import { readTestnetContractOpsTtl } from "@repo/stellar/contract-ops-rpc";
import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import type {
  TestnetContractOpsTtlObservation,
  TestnetContractOpsTtlResult,
} from "@repo/stellar/contract-ops-rpc";

import { internal } from "../_generated/api";
import { action, internalAction } from "../_generated/server";
import { getAuthenticatedIdentity } from "../auth/identity";
import { CONTRACT_OPS_FRESHNESS_MS } from "./observations";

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
    error instanceof Error && /not authenticated|unauthorized|access required/i.test(error.message)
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

const extensionBaselineValidator = v.object({
  liveUntilLedgerSeq: v.number(),
  observedLedger: v.number(),
  observedAt: v.number(),
  remainingLedgers: v.number(),
  wasmHash: v.string(),
});

const verifyExtensionTargetResultValidator = v.union(
  v.object({
    status: v.literal("verified"),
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
  }),
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("unavailable") }),
  v.object({ status: v.literal("unsupported") }),
  v.object({ status: v.literal("stale") }),
);

type ExtensionTargetArgs = {
  projectId: Id<"projects">;
  trackerId: Id<"contractOpsTrackers">;
  contractId: string;
  sourceAddress: string;
  network: "testnet";
  entryKind: "instance" | "code";
  expectedWasmHash?: string;
};

type StoredContractOpsObservation = {
  liveUntilLedgerSeq: number;
  observedLedger: number;
  observedAt: number;
  wasmHash: string;
};

type AuthorizedExtensionTarget =
  | {
      status: "authorized";
      projectId: Id<"projects">;
      trackerId: Id<"contractOpsTrackers">;
      projectContractId: Id<"projectContracts">;
      projectContractUpdatedAt: number;
      contractId: string;
      lastGoodInstance?: StoredContractOpsObservation;
      lastGoodCode?: StoredContractOpsObservation;
      sourceAddress: string;
      network: "testnet";
      entryKind: "instance" | "code";
    }
  | { status: "unauthorized" }
  | { status: "unavailable" };

type VerifyLiveExtensionTargetResult =
  | {
      status: "verified";
      projectId: Id<"projects">;
      trackerId: Id<"contractOpsTrackers">;
      projectContractId: Id<"projectContracts">;
      projectContractUpdatedAt: number;
      contractId: string;
      sourceAddress: string;
      network: "testnet";
      entryKind: "instance" | "code";
      ledgerKeyXdr: string;
      baseline: {
        liveUntilLedgerSeq: number;
        observedLedger: number;
        observedAt: number;
        remainingLedgers: number;
        wasmHash: string;
      };
    }
  | { status: "unauthorized" | "unavailable" | "unsupported" | "stale" };

function trackerWasmHash(target: {
  lastGoodInstance?: StoredContractOpsObservation;
  lastGoodCode?: StoredContractOpsObservation;
}): string | null {
  const observations = [target.lastGoodInstance, target.lastGoodCode].filter(
    (observation): observation is StoredContractOpsObservation => observation !== undefined,
  );
  if (observations.length === 0) return null;
  if (
    observations.some(
      (observation) =>
        !Number.isSafeInteger(observation.observedLedger) ||
        observation.observedLedger <= 0 ||
        !/^[0-9a-f]{64}$/.test(observation.wasmHash),
    )
  ) {
    return null;
  }

  const latestLedger = Math.max(...observations.map((observation) => observation.observedLedger));
  const latest = observations.filter((observation) => observation.observedLedger === latestLedger);
  const hashes = new Set(latest.map((observation) => observation.wasmHash));
  if (hashes.size !== 1) return null;

  const [wasmHash] = hashes;
  return wasmHash && /^[0-9a-f]{64}$/.test(wasmHash) ? wasmHash : null;
}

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
    !Number.isSafeInteger(observation.liveUntilLedgerSeq) ||
    !Number.isSafeInteger(observation.observedLedger) ||
    !Number.isSafeInteger(observation.observedAt) ||
    observation.liveUntilLedgerSeq > 0xffff_ffff ||
    observation.observedLedger <= 0 ||
    observation.observedAt < 0 ||
    observation.liveUntilLedgerSeq < observation.observedLedger ||
    observation.remainingLedgers !== observation.liveUntilLedgerSeq - observation.observedLedger ||
    observation.wasmHash !== wasmHash ||
    observation.observedAt > now ||
    now - observation.observedAt >= CONTRACT_OPS_FRESHNESS_MS
  ) {
    return null;
  }
  return observation;
}

/** Verify one tracked entry against a fresh Testnet read for downstream preparation. */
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
  handler: async (ctx, args: ExtensionTargetArgs): Promise<VerifyLiveExtensionTargetResult> => {
    const targetArgs = {
      projectId: args.projectId,
      trackerId: args.trackerId,
      contractId: args.contractId,
      sourceAddress: args.sourceAddress,
      network: args.network,
      entryKind: args.entryKind,
    };
    const authorized: AuthorizedExtensionTarget = await ctx.runQuery(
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

    const current: AuthorizedExtensionTarget = await ctx.runQuery(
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
  },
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
