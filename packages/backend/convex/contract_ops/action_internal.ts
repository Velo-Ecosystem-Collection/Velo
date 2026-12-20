import { assertValidContractId } from "@repo/stellar/validation";
import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

import { internalMutation } from "../_generated/server";
import { requireProjectRole } from "../playground_projects/helpers";
import { consumeBucket } from "../rate_limits/mutations";
import { contractOpsAttemptOutcomeValidator, contractOpsObservationValidator } from "./schema";

const REFRESH_COOLDOWN_MS = 30_000;
const REFRESH_MAX_AGE_MS = 20_000;
const INITIAL_CHECK_DELAY_MS = 120_000;

const claimResultValidator = v.union(
  v.object({
    status: v.literal("claimed"),
    mode: v.literal("start"),
    claimedAt: v.number(),
    projectContractId: v.id("projectContracts"),
    contractId: v.string(),
    projectContractUpdatedAt: v.number(),
  }),
  v.object({
    status: v.literal("claimed"),
    mode: v.literal("refresh"),
    claimedAt: v.number(),
    projectContractId: v.id("projectContracts"),
    contractId: v.string(),
    projectContractUpdatedAt: v.number(),
    trackerId: v.id("contractOpsTrackers"),
    trackerUpdatedAt: v.number(),
  }),
  v.object({ status: v.literal("already_tracked"), trackerId: v.id("contractOpsTrackers") }),
  v.object({ status: v.literal("cooldown"), retryAfterMs: v.number() }),
  v.object({ status: v.literal("unavailable") }),
);

function refreshScopeKey(projectId: Id<"projects">): string {
  return `contractops:refresh:${projectId}`;
}

async function claimRefresh(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  now: number,
  target: {
    mode: "start" | "refresh";
    projectContractId: Id<"projectContracts">;
    contractId: string;
    projectContractUpdatedAt: number;
  } & (
    | { mode: "start" }
    | {
        mode: "refresh";
        trackerId: Id<"contractOpsTrackers">;
        trackerUpdatedAt: number;
      }
  ),
) {
  const bucket = await consumeBucket(
    ctx,
    refreshScopeKey(projectId),
    1,
    1 / (REFRESH_COOLDOWN_MS / 1_000),
    now,
  );
  return bucket.allowed
    ? { status: "claimed" as const, claimedAt: now, ...target }
    : {
        status: "cooldown" as const,
        retryAfterMs: bucket.retryAfterMs,
      };
}

async function findTracker(ctx: MutationCtx, projectId: Id<"projects">, contractId: string) {
  const trackers = await ctx.db
    .query("contractOpsTrackers")
    .withIndex("by_project_id_and_contract_id", (q) =>
      q.eq("projectId", projectId).eq("contractId", contractId),
    )
    .take(2);
  if (trackers.length > 1) throw new Error("Ambiguous ContractOps tracker");
  return trackers[0] ?? null;
}

/** Authorize the target and reserve one project-wide Testnet read before RPC. */
export const claimStart = internalMutation({
  args: { projectId: v.id("projects"), projectContractId: v.id("projectContracts") },
  returns: claimResultValidator,
  handler: async (ctx, args) => {
    await requireProjectRole(ctx, args.projectId, "editor");
    const link = await ctx.db.get(args.projectContractId);
    if (!link || link.projectId !== args.projectId || link.status !== "active") {
      return { status: "unavailable" as const };
    }
    let contractId: string;
    try {
      contractId = assertValidContractId(link.contractId);
    } catch {
      return { status: "unavailable" as const };
    }
    const tracker = await findTracker(ctx, args.projectId, contractId);
    if (tracker) {
      if (tracker.projectContractId !== link._id) return { status: "unavailable" as const };
      return { status: "already_tracked" as const, trackerId: tracker._id };
    }
    return await claimRefresh(ctx, args.projectId, Date.now(), {
      mode: "start",
      projectContractId: link._id,
      contractId,
      projectContractUpdatedAt: link.updatedAt,
    });
  },
});

export const claimRefreshAction = internalMutation({
  args: {
    projectId: v.id("projects"),
    trackerId: v.id("contractOpsTrackers"),
  },
  returns: claimResultValidator,
  handler: async (ctx, args) => {
    await requireProjectRole(ctx, args.projectId, "editor");
    const tracker = await ctx.db.get(args.trackerId);
    if (!tracker || tracker.projectId !== args.projectId) {
      return { status: "unavailable" as const };
    }
    const link = await ctx.db.get(tracker.projectContractId);
    if (
      !link ||
      link.projectId !== args.projectId ||
      link.status !== "active" ||
      link.contractId !== tracker.contractId
    ) {
      return { status: "unavailable" as const };
    }
    return await claimRefresh(ctx, args.projectId, Date.now(), {
      mode: "refresh",
      projectContractId: link._id,
      contractId: tracker.contractId,
      projectContractUpdatedAt: link.updatedAt,
      trackerId: tracker._id,
      trackerUpdatedAt: tracker.updatedAt,
    });
  },
});

const observationOptionalValidator = v.optional(contractOpsObservationValidator);
const completionResultValidator = v.union(
  v.object({ status: v.literal("completed"), trackerId: v.id("contractOpsTrackers") }),
  v.object({ status: v.literal("stale") }),
);

function isFreshObservation(
  next: { observedLedger: number },
  previous: { observedLedger: number } | undefined,
): boolean {
  return previous === undefined || next.observedLedger >= previous.observedLedger;
}

function outcomeAfterMerge(
  requested: "success" | "instance_only" | "code_only" | "unavailable" | "unsupported",
  instanceAccepted: boolean,
  codeAccepted: boolean,
) {
  if (requested === "unsupported") return "unsupported" as const;
  if (requested === "unavailable") return "unavailable" as const;
  if (instanceAccepted && codeAccepted) return "success" as const;
  if (instanceAccepted) return "instance_only" as const;
  if (codeAccepted) return "code_only" as const;
  return "unavailable" as const;
}

async function validateCompletionTarget(
  ctx: MutationCtx,
  args: {
    projectId: Id<"projects">;
    projectContractId: Id<"projectContracts">;
    contractId: string;
    projectContractUpdatedAt: number;
    claimedAt: number;
    trackerId?: Id<"contractOpsTrackers">;
    trackerUpdatedAt?: number;
  },
) {
  try {
    await requireProjectRole(ctx, args.projectId, "editor");
  } catch {
    return null;
  }
  const now = Date.now();
  if (
    !Number.isSafeInteger(args.claimedAt) ||
    args.claimedAt > now ||
    now - args.claimedAt > REFRESH_MAX_AGE_MS
  ) {
    return null;
  }
  const link = await ctx.db.get(args.projectContractId);
  if (
    !link ||
    link.projectId !== args.projectId ||
    link.status !== "active" ||
    link.contractId !== args.contractId ||
    link.updatedAt !== args.projectContractUpdatedAt
  ) {
    return null;
  }
  if (args.trackerId === undefined) {
    return (await findTracker(ctx, args.projectId, args.contractId)) === null ? { link } : null;
  }
  const tracker = await ctx.db.get(args.trackerId);
  if (
    !tracker ||
    tracker.projectId !== args.projectId ||
    tracker.projectContractId !== link._id ||
    tracker.contractId !== args.contractId ||
    tracker.updatedAt !== args.trackerUpdatedAt
  ) {
    return null;
  }
  return { link, tracker };
}

export const completeStart = internalMutation({
  args: {
    projectId: v.id("projects"),
    projectContractId: v.id("projectContracts"),
    contractId: v.string(),
    projectContractUpdatedAt: v.number(),
    claimedAt: v.number(),
    outcome: contractOpsAttemptOutcomeValidator,
    instance: observationOptionalValidator,
    code: observationOptionalValidator,
  },
  returns: completionResultValidator,
  handler: async (ctx, args) => {
    const target = await validateCompletionTarget(ctx, args);
    if (!target) return { status: "stale" as const };
    const now = Date.now();
    const trackerId = await ctx.db.insert("contractOpsTrackers", {
      projectId: args.projectId,
      projectContractId: args.projectContractId,
      contractId: args.contractId,
      network: "testnet",
      latestAttempt: { outcome: args.outcome, attemptedAt: args.claimedAt },
      ...(args.instance ? { lastGoodInstance: args.instance } : {}),
      ...(args.code ? { lastGoodCode: args.code } : {}),
      createdAt: args.claimedAt,
      updatedAt: now,
      nextCheckAt: now + INITIAL_CHECK_DELAY_MS,
    });
    return { status: "completed" as const, trackerId };
  },
});

export const completeRefresh = internalMutation({
  args: {
    projectId: v.id("projects"),
    projectContractId: v.id("projectContracts"),
    contractId: v.string(),
    projectContractUpdatedAt: v.number(),
    trackerId: v.id("contractOpsTrackers"),
    trackerUpdatedAt: v.number(),
    claimedAt: v.number(),
    outcome: contractOpsAttemptOutcomeValidator,
    instance: observationOptionalValidator,
    code: observationOptionalValidator,
  },
  returns: completionResultValidator,
  handler: async (ctx, args) => {
    const target = await validateCompletionTarget(ctx, args);
    if (!target?.tracker) return { status: "stale" as const };
    const tracker = target.tracker;
    const instance =
      args.instance && isFreshObservation(args.instance, tracker.lastGoodInstance)
        ? args.instance
        : undefined;
    const code =
      args.code && isFreshObservation(args.code, tracker.lastGoodCode) ? args.code : undefined;
    const outcome = outcomeAfterMerge(args.outcome, instance !== undefined, code !== undefined);
    await ctx.db.patch(tracker._id, {
      latestAttempt: { outcome, attemptedAt: args.claimedAt },
      ...(instance ? { lastGoodInstance: instance } : {}),
      ...(code ? { lastGoodCode: code } : {}),
      updatedAt: Date.now(),
    });
    return { status: "completed" as const, trackerId: tracker._id };
  },
});
