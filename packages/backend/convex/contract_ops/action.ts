"use node";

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
