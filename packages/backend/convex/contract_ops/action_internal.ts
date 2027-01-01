import {
  deriveContractCodeKey,
  deriveContractInstanceKey,
} from "@repo/stellar/contract-ops-ledger-keys";
import {
  assertValidContractId,
  assertValidPublicKey,
  assertValidTransactionHash,
} from "@repo/stellar/validation";
import { compareValues, type Infer, v } from "convex/values";

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

import { internalMutation, internalQuery } from "../_generated/server";
import { requireProjectRole } from "../playground_projects/helpers";
import { consumeBucket } from "../rate_limits/mutations";
import {
  CONTRACT_OPS_FRESHNESS_MS,
  isFreshExtensionBaseline,
  trackerWasmHash,
  updateContractOpsWarningEntry,
  updateContractOpsWarningEvaluation,
} from "./observations";
import {
  contractOpsAttemptOutcomeValidator,
  contractOpsObservationValidator,
  extensionPreparationIntentValidator,
  extensionTargetValidator,
  verifiedExtensionObservationValidator,
  verifiedExtensionTargetValidator,
} from "./schema";

const REFRESH_COOLDOWN_MS = 30_000;
const REFRESH_MAX_AGE_MS = 20_000;
const REFRESH_LEASE_MS = 20_000;
const INITIAL_CHECK_DELAY_MS = 120_000;
const SECOND_FAILURE_DELAY_MS = 240_000;
const MAX_FAILURE_DELAY_MS = 300_000;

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
    leaseToken: v.optional(v.string()),
  }),
  v.object({ status: v.literal("already_tracked"), trackerId: v.id("contractOpsTrackers") }),
  v.object({ status: v.literal("cooldown"), retryAfterMs: v.number() }),
  v.object({ status: v.literal("unavailable") }),
);

const scheduledClaimResultValidator = v.union(
  v.object({
    status: v.literal("claimed"),
    trackerId: v.id("contractOpsTrackers"),
    leaseToken: v.string(),
    contractId: v.string(),
  }),
  v.object({ status: v.literal("busy") }),
  v.object({ status: v.literal("not_due") }),
  v.object({ status: v.literal("skipped") }),
);

const extensionTargetArgs = extensionTargetValidator
  .pick("projectId", "trackerId", "contractId", "sourceAddress", "network", "entryKind")
  .extend({ expectedProjectContractUpdatedAt: v.optional(v.number()) });

const extensionTargetResultValidator = v.union(
  extensionTargetValidator.omit("ledgerKeyXdr", "baseline").extend({
    status: v.literal("authorized"),
    lastGoodInstance: v.optional(contractOpsObservationValidator),
    lastGoodCode: v.optional(contractOpsObservationValidator),
  }),
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("unavailable") }),
);

/** Return the oldest due trackers up to the bounded worker limit. */
export const selectDueTrackers = internalQuery({
  args: { now: v.number(), limit: v.number() },
  returns: v.array(v.id("contractOpsTrackers")),
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(Math.floor(args.limit), 12));
    const trackers = await ctx.db
      .query("contractOpsTrackers")
      .withIndex("by_next_check_at", (q) =>
        q.gt("nextCheckAt", undefined).lte("nextCheckAt", args.now),
      )
      .take(limit);
    return trackers.map((tracker) => tracker._id);
  },
});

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

function leaseToken() {
  return crypto.randomUUID();
}

async function claimTrackerRefresh(
  ctx: MutationCtx,
  tracker: Doc<"contractOpsTrackers">,
  projectContractUpdatedAt: number,
  source: "manual" | "scheduled",
  now: number,
) {
  if (tracker.refreshLease && tracker.refreshLease.expiresAt > now) {
    return { status: "busy" as const };
  }
  const token = leaseToken();
  await ctx.db.patch(tracker._id, {
    refreshLease: {
      token,
      source,
      claimedAt: now,
      expiresAt: now + REFRESH_LEASE_MS,
      projectContractUpdatedAt,
    },
  });
  return { status: "claimed" as const, trackerId: tracker._id, token };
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

async function findActiveTrackedTarget(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  trackerId: Id<"contractOpsTrackers">,
) {
  const tracker = await ctx.db.get(trackerId);
  if (!tracker || tracker.projectId !== projectId || tracker.network !== "testnet") return null;

  const link = await ctx.db.get("projectContracts", tracker.projectContractId);
  if (
    !link ||
    link.projectId !== projectId ||
    link.status !== "active" ||
    link.contractId !== tracker.contractId
  ) {
    return null;
  }

  return { tracker, link };
}

/** Apply the same session and Registry checks inside reads and preparation writes. */
async function resolveExtensionTarget(
  ctx: QueryCtx | MutationCtx,
  args: Infer<typeof extensionTargetArgs>,
): Promise<Infer<typeof extensionTargetResultValidator>> {
  let access;
  try {
    access = await requireProjectRole(ctx, args.projectId, "editor");
  } catch (error) {
    if (
      error instanceof Error &&
      /not authenticated|unauthorized|access required|project is retired|invalid stellar account address/i.test(
        error.message,
      )
    ) {
      return { status: "unauthorized" as const };
    }
    return { status: "unavailable" as const };
  }

  let sourceAddress: string;
  let contractId: string;
  try {
    sourceAddress = assertValidPublicKey(args.sourceAddress);
    contractId = assertValidContractId(args.contractId);
  } catch {
    return { status: "unavailable" as const };
  }
  if (sourceAddress !== access.address) return { status: "unauthorized" as const };

  const target = await findActiveTrackedTarget(ctx, args.projectId, args.trackerId);
  if (
    !target ||
    target.tracker.contractId !== contractId ||
    !Number.isSafeInteger(target.link.updatedAt) ||
    target.link.updatedAt < 0
  ) {
    return { status: "unavailable" as const };
  }
  if (
    args.expectedProjectContractUpdatedAt !== undefined &&
    (!Number.isSafeInteger(args.expectedProjectContractUpdatedAt) ||
      args.expectedProjectContractUpdatedAt !== target.link.updatedAt)
  ) {
    return { status: "unavailable" as const };
  }

  return {
    status: "authorized" as const,
    projectId: args.projectId,
    trackerId: target.tracker._id,
    projectContractId: target.link._id,
    projectContractUpdatedAt: target.link.updatedAt,
    contractId,
    ...(target.tracker.lastGoodInstance
      ? { lastGoodInstance: target.tracker.lastGoodInstance }
      : {}),
    ...(target.tracker.lastGoodCode ? { lastGoodCode: target.tracker.lastGoodCode } : {}),
    sourceAddress: access.address,
    network: "testnet" as const,
    entryKind: args.entryKind,
  };
}

export const authorizeExtensionTarget = internalQuery({
  args: extensionTargetArgs.fields,
  returns: extensionTargetResultValidator,
  handler: resolveExtensionTarget,
});

async function requirePreparationTarget(
  ctx: QueryCtx | MutationCtx,
  target: Infer<typeof extensionTargetValidator>,
) {
  const current = await resolveExtensionTarget(ctx, {
    ...target,
    expectedProjectContractUpdatedAt: target.projectContractUpdatedAt,
  });
  if (
    current.status !== "authorized" ||
    current.sourceAddress !== target.sourceAddress ||
    current.contractId !== target.contractId ||
    current.projectContractId !== target.projectContractId ||
    trackerWasmHash(current) !== target.baseline.wasmHash
  ) {
    throw new Error("Extension target unavailable");
  }
  return current;
}

async function requirePreparationSourceAccess(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  sourceAddress: string,
) {
  const access = await requireProjectRole(ctx, projectId, "editor");
  if (access.address !== sourceAddress) throw new Error("Extension source wallet changed");
  return access;
}

async function hasUnresolvedExtensionSubmission(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  trackerId: Id<"contractOpsTrackers">,
) {
  const statuses = [undefined, "pending", "duplicate", "unknown"] as const;
  for (const submissionStatus of statuses) {
    const unresolved = await ctx.db
      .query("contractOpsExtensionPreparations")
      .withIndex("by_project_tracker_submission_status_and_claimed_at", (q) =>
        q
          .eq("projectId", projectId)
          .eq("trackerId", trackerId)
          .eq("submissionStatus", submissionStatus)
          .gt("claimedAt", undefined),
      )
      .take(1);
    if (unresolved.length > 0) return true;
  }
  return false;
}

/** Persist the verified snapshot with the hash and time bound from the trusted builder. */
export const storeExtensionPreparation = internalMutation({
  args: {
    target: verifiedExtensionTargetValidator,
    preparedHash: v.string(),
    expiresAt: v.number(),
    intent: extensionPreparationIntentValidator,
  },
  returns: v.id("contractOpsExtensionPreparations"),
  handler: async (ctx, { target, preparedHash, expiresAt, intent }) => {
    const current = await requirePreparationTarget(ctx, target);
    const now = Date.now();
    const { baseline } = target;
    if (
      !isFreshExtensionBaseline(baseline, now) ||
      baseline.observedLedger < (current.lastGoodInstance?.observedLedger ?? 0) ||
      baseline.observedLedger < (current.lastGoodCode?.observedLedger ?? 0) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now ||
      expiresAt > baseline.observedAt + CONTRACT_OPS_FRESHNESS_MS ||
      !Number.isSafeInteger(intent.extendTo) ||
      intent.extendTo <= baseline.remainingLedgers ||
      intent.extendTo > 0xffff_ffff ||
      !Number.isSafeInteger(intent.simulationLedger) ||
      intent.simulationLedger < baseline.observedLedger ||
      intent.simulationLedger >= baseline.liveUntilLedgerSeq ||
      !Number.isSafeInteger(intent.inclusionFeeStroops) ||
      intent.inclusionFeeStroops < 1 ||
      !/^[1-9][0-9]{0,18}$/.test(intent.resourceFeeStroops) ||
      !Number.isSafeInteger(intent.totalFeeStroops) ||
      intent.totalFeeStroops > 0xffff_ffff ||
      BigInt(intent.resourceFeeStroops) + BigInt(intent.inclusionFeeStroops) !==
        BigInt(intent.totalFeeStroops)
    ) {
      throw new Error("Invalid extension baseline or expiry");
    }
    const key =
      target.entryKind === "instance"
        ? deriveContractInstanceKey(target.contractId)
        : deriveContractCodeKey(baseline.wasmHash);
    if (target.ledgerKeyXdr !== key.toXDR("base64")) {
      throw new Error("Invalid extension ledger key");
    }

    const { status: _status, ...snapshot } = target;
    const preparation = {
      ...snapshot,
      preparedHash: assertValidTransactionHash(preparedHash),
      expiresAt,
      intent,
    };
    if (await hasUnresolvedExtensionSubmission(ctx, preparation.projectId, preparation.trackerId)) {
      throw new Error("An extension submission is unresolved");
    }
    // The Testnet hash is shared across projects. Only an exact unclaimed retry can reuse it.
    const existing = await ctx.db
      .query("contractOpsExtensionPreparations")
      .withIndex("by_prepared_hash", (q) => q.eq("preparedHash", preparation.preparedHash))
      .unique();
    if (existing) {
      const { _id, _creationTime, ...stored } = existing;
      if (compareValues(stored, preparation) !== 0) {
        throw new Error("Extension preparation unavailable");
      }
      return _id;
    }
    return await ctx.db.insert("contractOpsExtensionPreparations", preparation);
  },
});

/** Only the first authorized claim may proceed. A claim is not a submission receipt. */
export const claimExtensionPreparation = internalMutation({
  args: {
    projectId: v.id("projects"),
    preparationId: v.id("contractOpsExtensionPreparations"),
    preparedHash: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const preparation = await ctx.db.get("contractOpsExtensionPreparations", args.preparationId);
    if (
      !preparation ||
      preparation.projectId !== args.projectId ||
      preparation.preparedHash !== assertValidTransactionHash(args.preparedHash)
    ) {
      throw new Error("Extension preparation unavailable");
    }
    const current = await requirePreparationTarget(ctx, preparation);
    const selectedObservation =
      preparation.entryKind === "instance" ? current.lastGoodInstance : current.lastGoodCode;
    if (
      selectedObservation &&
      selectedObservation.observedLedger >= preparation.baseline.observedLedger &&
      (selectedObservation.liveUntilLedgerSeq !== preparation.baseline.liveUntilLedgerSeq ||
        selectedObservation.wasmHash !== preparation.baseline.wasmHash)
    ) {
      throw new Error("Extension target changed");
    }
    const now = Date.now();
    if (preparation.expiresAt <= now) throw new Error("Extension preparation expired");
    if (preparation.claimedAt !== undefined) return false;
    if (await hasUnresolvedExtensionSubmission(ctx, preparation.projectId, preparation.trackerId)) {
      throw new Error("An extension submission is unresolved");
    }
    await ctx.db.patch(preparation._id, { claimedAt: now });
    return true;
  },
});

const extensionSubmissionResultValidator = v.union(
  extensionTargetValidator.extend({
    status: v.literal("authorized"),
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
    inclusionLedger: v.optional(v.number()),
    verifiedObservation: v.optional(verifiedExtensionObservationValidator),
  }),
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("unavailable") }),
);

/** Load a preparation only for its currently authorized source wallet. */
export const getExtensionSubmission = internalQuery({
  args: {
    projectId: v.id("projects"),
    preparationId: v.id("contractOpsExtensionPreparations"),
    requireCurrentTarget: v.optional(v.boolean()),
  },
  returns: extensionSubmissionResultValidator,
  handler: async (ctx, args) => {
    const preparation = await ctx.db.get(args.preparationId);
    if (!preparation || preparation.projectId !== args.projectId) {
      return { status: "unavailable" as const };
    }
    try {
      if (preparation.claimedAt !== undefined) {
        await requirePreparationSourceAccess(ctx, args.projectId, preparation.sourceAddress);
        if (args.requireCurrentTarget) await requirePreparationTarget(ctx, preparation);
      } else {
        await requirePreparationTarget(ctx, preparation);
      }
    } catch (error) {
      if (
        error instanceof Error &&
        /not authenticated|unauthorized|access required|project is retired|source wallet changed/i.test(
          error.message,
        )
      ) {
        return { status: "unauthorized" as const };
      }
      return { status: "unavailable" as const };
    }
    return {
      status: "authorized" as const,
      projectId: preparation.projectId,
      trackerId: preparation.trackerId,
      projectContractId: preparation.projectContractId,
      projectContractUpdatedAt: preparation.projectContractUpdatedAt,
      contractId: preparation.contractId,
      sourceAddress: preparation.sourceAddress,
      network: preparation.network,
      entryKind: preparation.entryKind,
      ledgerKeyXdr: preparation.ledgerKeyXdr,
      baseline: preparation.baseline,
      preparedHash: preparation.preparedHash,
      expiresAt: preparation.expiresAt,
      ...(preparation.intent ? { intent: preparation.intent } : {}),
      ...(preparation.claimedAt !== undefined ? { claimedAt: preparation.claimedAt } : {}),
      ...(preparation.submissionStatus ? { submissionStatus: preparation.submissionStatus } : {}),
      ...(preparation.inclusionLedger !== undefined
        ? { inclusionLedger: preparation.inclusionLedger }
        : {}),
      ...(preparation.verifiedObservation
        ? { verifiedObservation: preparation.verifiedObservation }
        : {}),
    };
  },
});

/** Record one sanitized send outcome after the single-use claim has been acquired. */
export const recordExtensionSubmission = internalMutation({
  args: {
    projectId: v.id("projects"),
    preparationId: v.id("contractOpsExtensionPreparations"),
    preparedHash: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("duplicate"),
      v.literal("confirmed"),
      v.literal("failed"),
      v.literal("rejected"),
      v.literal("unknown"),
      v.literal("not_sent"),
    ),
    inclusionLedger: v.optional(v.number()),
  },
  returns: v.object({
    status: v.union(
      v.literal("pending"),
      v.literal("duplicate"),
      v.literal("confirmed"),
      v.literal("failed"),
      v.literal("rejected"),
      v.literal("unknown"),
      v.literal("not_sent"),
    ),
    inclusionLedger: v.optional(v.number()),
  }),
  handler: async (ctx, args) => {
    const preparation = await ctx.db.get(args.preparationId);
    if (
      !preparation ||
      preparation.projectId !== args.projectId ||
      preparation.preparedHash !== assertValidTransactionHash(args.preparedHash) ||
      preparation.claimedAt === undefined
    ) {
      throw new Error("Extension submission unavailable");
    }
    await requirePreparationSourceAccess(ctx, args.projectId, preparation.sourceAddress);
    if (
      preparation.submissionStatus === "confirmed" ||
      preparation.submissionStatus === "failed" ||
      preparation.submissionStatus === "rejected" ||
      preparation.submissionStatus === "not_sent"
    ) {
      return {
        status: preparation.submissionStatus,
        ...(preparation.inclusionLedger !== undefined
          ? { inclusionLedger: preparation.inclusionLedger }
          : {}),
      };
    }
    if (
      preparation.submissionStatus &&
      (args.status === "pending" || args.status === "duplicate" || args.status === "unknown")
    ) {
      return { status: preparation.submissionStatus };
    }
    if (
      (args.status === "confirmed" || args.status === "failed") &&
      (args.inclusionLedger === undefined ||
        !Number.isSafeInteger(args.inclusionLedger) ||
        args.inclusionLedger < 1 ||
        args.inclusionLedger > 0xffff_ffff)
    ) {
      throw new Error("Invalid extension receipt");
    }
    await ctx.db.patch(preparation._id, {
      submissionStatus: args.status,
      submissionUpdatedAt: Date.now(),
      ...(args.status === "confirmed" || args.status === "failed"
        ? { inclusionLedger: args.inclusionLedger }
        : {}),
    });
    return {
      status: args.status,
      ...(args.status === "confirmed" || args.status === "failed"
        ? { inclusionLedger: args.inclusionLedger }
        : {}),
    };
  },
});

const extensionReceiptResultValidator = v.union(
  v.object({
    status: v.literal("authorized"),
    projectId: v.id("projects"),
    trackerId: v.id("contractOpsTrackers"),
    projectContractId: v.id("projectContracts"),
    projectContractUpdatedAt: v.number(),
    contractId: v.string(),
    entryKind: v.union(v.literal("instance"), v.literal("code")),
    ledgerKeyXdr: v.string(),
    baseline: contractOpsObservationValidator.extend({ remainingLedgers: v.number() }),
    preparedHash: v.string(),
    sourceAddress: v.string(),
    simulationLedger: v.optional(v.number()),
    claimedAt: v.number(),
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
    inclusionLedger: v.optional(v.number()),
    verifiedObservation: v.optional(verifiedExtensionObservationValidator),
  }),
  v.object({ status: v.literal("unauthorized") }),
  v.object({ status: v.literal("unavailable") }),
);

/** Authorize receipt recovery using the original signer, independently of the current tracker. */
export const getExtensionReceipt = internalQuery({
  args: {
    projectId: v.id("projects"),
    preparationId: v.id("contractOpsExtensionPreparations"),
  },
  returns: extensionReceiptResultValidator,
  handler: async (ctx, args) => {
    const preparation = await ctx.db.get(args.preparationId);
    if (!preparation || preparation.projectId !== args.projectId) {
      return { status: "unavailable" as const };
    }
    try {
      await requirePreparationSourceAccess(ctx, args.projectId, preparation.sourceAddress);
    } catch (error) {
      if (
        error instanceof Error &&
        /not authenticated|unauthorized|access required|project is retired|source wallet changed/i.test(
          error.message,
        )
      ) {
        return { status: "unauthorized" as const };
      }
      return { status: "unavailable" as const };
    }
    if (preparation.claimedAt === undefined) return { status: "unavailable" as const };
    return {
      status: "authorized" as const,
      projectId: preparation.projectId,
      trackerId: preparation.trackerId,
      projectContractId: preparation.projectContractId,
      projectContractUpdatedAt: preparation.projectContractUpdatedAt,
      contractId: preparation.contractId,
      entryKind: preparation.entryKind,
      ledgerKeyXdr: preparation.ledgerKeyXdr,
      baseline: preparation.baseline,
      preparedHash: preparation.preparedHash,
      sourceAddress: preparation.sourceAddress,
      ...(preparation.intent ? { simulationLedger: preparation.intent.simulationLedger } : {}),
      claimedAt: preparation.claimedAt,
      ...(preparation.submissionStatus ? { submissionStatus: preparation.submissionStatus } : {}),
      ...(preparation.inclusionLedger !== undefined
        ? { inclusionLedger: preparation.inclusionLedger }
        : {}),
      ...(preparation.verifiedObservation
        ? { verifiedObservation: preparation.verifiedObservation }
        : {}),
    };
  },
});

/** Save first valid post-confirmation evidence and update only a still-current tracker. */
export const saveExtensionVerification = internalMutation({
  args: {
    projectId: v.id("projects"),
    preparationId: v.id("contractOpsExtensionPreparations"),
    preparedHash: v.string(),
    inclusionLedger: v.number(),
    observation: verifiedExtensionObservationValidator,
  },
  returns: v.union(
    v.object({ status: v.literal("saved"), observation: verifiedExtensionObservationValidator }),
    v.object({ status: v.literal("unauthorized") }),
    v.object({ status: v.literal("unavailable") }),
  ),
  handler: async (ctx, args) => {
    const preparation = await ctx.db.get(args.preparationId);
    if (
      !preparation ||
      preparation.projectId !== args.projectId ||
      preparation.preparedHash !== assertValidTransactionHash(args.preparedHash)
    ) {
      return { status: "unavailable" as const };
    }
    try {
      await requirePreparationSourceAccess(ctx, args.projectId, preparation.sourceAddress);
    } catch (error) {
      if (
        error instanceof Error &&
        /not authenticated|unauthorized|access required|project is retired|source wallet changed/i.test(
          error.message,
        )
      ) {
        return { status: "unauthorized" as const };
      }
      return { status: "unavailable" as const };
    }
    const observation = preparation.verifiedObservation ?? args.observation;
    if (
      preparation.submissionStatus !== "confirmed" ||
      preparation.inclusionLedger !== args.inclusionLedger ||
      !Number.isSafeInteger(args.inclusionLedger)
    ) {
      return { status: "unavailable" as const };
    }
    if (
      !preparation.verifiedObservation &&
      (!isFreshExtensionBaseline(observation, Date.now()) ||
        observation.observedLedger < args.inclusionLedger ||
        observation.liveUntilLedgerSeq <= preparation.baseline.liveUntilLedgerSeq ||
        observation.wasmHash !== preparation.baseline.wasmHash)
    ) {
      return { status: "unavailable" as const };
    }
    const expectedKey =
      preparation.entryKind === "instance"
        ? deriveContractInstanceKey(preparation.contractId)
        : deriveContractCodeKey(preparation.baseline.wasmHash);
    if (preparation.ledgerKeyXdr !== expectedKey.toXDR("base64")) {
      return { status: "unavailable" as const };
    }

    if (!preparation.verifiedObservation) {
      await ctx.db.patch(preparation._id, { verifiedObservation: observation });
    }

    const tracker = await ctx.db.get("contractOpsTrackers", preparation.trackerId);
    const project = await ctx.db.get("projects", preparation.projectId);
    const link = await ctx.db.get("projectContracts", preparation.projectContractId);
    if (
      !tracker ||
      !project ||
      !link ||
      tracker.projectId !== preparation.projectId ||
      tracker.projectContractId !== preparation.projectContractId ||
      tracker.contractId !== preparation.contractId ||
      tracker.network !== "testnet" ||
      link.projectId !== preparation.projectId ||
      link.status !== "active" ||
      link.contractId !== preparation.contractId ||
      link.updatedAt !== preparation.projectContractUpdatedAt ||
      trackerWasmHash(tracker) !== preparation.baseline.wasmHash ||
      (tracker.refreshLease && tracker.refreshLease.expiresAt > Date.now())
    ) {
      return { status: "saved" as const, observation };
    }
    const latestLedger = Math.max(
      tracker.lastGoodInstance?.observedLedger ?? 0,
      tracker.lastGoodCode?.observedLedger ?? 0,
    );
    if (
      observation.observedLedger < latestLedger ||
      !isFreshExtensionBaseline(observation, Date.now())
    ) {
      return { status: "saved" as const, observation };
    }

    const entry = preparation.entryKind;
    const trackerObservation = {
      liveUntilLedgerSeq: observation.liveUntilLedgerSeq,
      observedLedger: observation.observedLedger,
      observedAt: observation.observedAt,
      wasmHash: observation.wasmHash,
    };
    const instance = entry === "instance" ? trackerObservation : tracker.lastGoodInstance;
    const code = entry === "code" ? trackerObservation : tracker.lastGoodCode;
    const policy = project.contractOpsWarningPolicy ?? { thresholdLedgers: null, revision: 0 };
    const now = Date.now();
    let instanceWarning = tracker.warningEvaluation?.instance;
    let codeWarning = tracker.warningEvaluation?.code;
    if (policy.thresholdLedgers !== null && entry === "instance") {
      instanceWarning = updateContractOpsWarningEntry(
        instanceWarning,
        policy,
        "instance",
        instance,
        "instance_only",
        now,
      );
    }
    if (policy.thresholdLedgers !== null && entry === "code") {
      codeWarning = updateContractOpsWarningEntry(
        codeWarning,
        policy,
        "code",
        code,
        "code_only",
        now,
      );
    }
    const warningEvaluation =
      policy.thresholdLedgers === null
        ? tracker.warningEvaluation
        : {
            policyRevision: policy.revision,
            ...(instanceWarning ? { instance: instanceWarning } : {}),
            ...(codeWarning ? { code: codeWarning } : {}),
          };
    await ctx.db.patch(tracker._id, {
      latestAttempt: {
        outcome: entry === "instance" ? "instance_only" : "code_only",
        attemptedAt: observation.observedAt,
      },
      ...(entry === "instance"
        ? { lastGoodInstance: trackerObservation }
        : { lastGoodCode: trackerObservation }),
      ...(warningEvaluation ? { warningEvaluation } : {}),
      updatedAt: now,
    });
    return { status: "saved" as const, observation };
  },
});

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
    const target = await findActiveTrackedTarget(ctx, args.projectId, args.trackerId);
    if (!target) return { status: "unavailable" as const };
    const { tracker, link } = target;
    const now = Date.now();
    if (tracker.refreshLease && tracker.refreshLease.expiresAt > now) {
      return { status: "cooldown" as const, retryAfterMs: tracker.refreshLease.expiresAt - now };
    }
    const claim = await claimRefresh(ctx, args.projectId, now, {
      mode: "refresh",
      projectContractId: link._id,
      contractId: tracker.contractId,
      projectContractUpdatedAt: link.updatedAt,
      trackerId: tracker._id,
      trackerUpdatedAt: tracker.updatedAt,
    });
    if (claim.status !== "claimed") return claim;
    if (claim.mode !== "refresh") return { status: "unavailable" as const };
    const lease = await claimTrackerRefresh(ctx, tracker, link.updatedAt, "manual", now);
    if (lease.status === "busy") {
      return { status: "cooldown" as const, retryAfterMs: REFRESH_LEASE_MS };
    }
    if (lease.status !== "claimed") return { status: "unavailable" as const };
    return {
      status: "claimed" as const,
      mode: "refresh" as const,
      claimedAt: claim.claimedAt,
      projectContractId: claim.projectContractId,
      contractId: claim.contractId,
      projectContractUpdatedAt: claim.projectContractUpdatedAt,
      trackerId: claim.trackerId,
      trackerUpdatedAt: claim.trackerUpdatedAt,
      leaseToken: lease.token,
    };
  },
});

/** Claim one due eligible tracker for the internal scheduled reader. */
export const claimScheduledRefresh = internalMutation({
  args: { trackerId: v.id("contractOpsTrackers") },
  returns: scheduledClaimResultValidator,
  handler: async (ctx, args) => {
    const tracker = await ctx.db.get("contractOpsTrackers", args.trackerId);
    if (!tracker || tracker.network !== "testnet") return { status: "skipped" as const };
    const now = Date.now();
    if (tracker.nextCheckAt === undefined || tracker.nextCheckAt > now) {
      return { status: "not_due" as const };
    }
    if (tracker.refreshLease && tracker.refreshLease.expiresAt > now) {
      return { status: "busy" as const };
    }
    const project = await ctx.db.get("projects", tracker.projectId);
    const link = await ctx.db.get("projectContracts", tracker.projectContractId);
    if (
      !project ||
      project.retiredAt !== undefined ||
      !link ||
      link.projectId !== tracker.projectId ||
      link.status !== "active" ||
      link.contractId !== tracker.contractId
    ) {
      await ctx.db.patch(tracker._id, { nextCheckAt: now + INITIAL_CHECK_DELAY_MS });
      return { status: "skipped" as const };
    }
    const lease = await claimTrackerRefresh(ctx, tracker, link.updatedAt, "scheduled", now);
    if (lease.status !== "claimed") return lease;
    return {
      status: "claimed" as const,
      trackerId: lease.trackerId,
      leaseToken: lease.token,
      contractId: tracker.contractId,
    };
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
    const project = await ctx.db.get("projects", args.projectId);
    if (!project) return { status: "stale" as const };
    const warningEvaluation = updateContractOpsWarningEvaluation(
      undefined,
      project.contractOpsWarningPolicy ?? { thresholdLedgers: null, revision: 0 },
      { instance: args.instance, code: args.code, outcome: args.outcome },
      now,
    );
    const trackerId = await ctx.db.insert("contractOpsTrackers", {
      projectId: args.projectId,
      projectContractId: args.projectContractId,
      contractId: args.contractId,
      network: "testnet",
      latestAttempt: { outcome: args.outcome, attemptedAt: args.claimedAt },
      ...(args.instance ? { lastGoodInstance: args.instance } : {}),
      ...(args.code ? { lastGoodCode: args.code } : {}),
      ...(warningEvaluation ? { warningEvaluation } : {}),
      createdAt: args.claimedAt,
      updatedAt: now,
      nextCheckAt: now + INITIAL_CHECK_DELAY_MS,
    });
    return { status: "completed" as const, trackerId };
  },
});

export const completeRefresh = internalMutation({
  args: {
    trackerId: v.id("contractOpsTrackers"),
    leaseToken: v.string(),
    outcome: contractOpsAttemptOutcomeValidator,
    instance: observationOptionalValidator,
    code: observationOptionalValidator,
  },
  returns: completionResultValidator,
  handler: async (ctx, args) => {
    const tracker = await ctx.db.get("contractOpsTrackers", args.trackerId);
    const now = Date.now();
    const lease = tracker?.refreshLease;
    if (
      !tracker ||
      !lease ||
      lease.token !== args.leaseToken ||
      lease.expiresAt <= now ||
      tracker.network !== "testnet"
    ) {
      return { status: "stale" as const };
    }
    if (lease.source === "manual") {
      try {
        await requireProjectRole(ctx, tracker.projectId, "editor");
      } catch {
        return { status: "stale" as const };
      }
    }
    const project = await ctx.db.get("projects", tracker.projectId);
    const link = await ctx.db.get("projectContracts", tracker.projectContractId);
    if (
      !project ||
      (lease.source === "scheduled" && project.retiredAt !== undefined) ||
      !link ||
      link.projectId !== tracker.projectId ||
      link.status !== "active" ||
      link.contractId !== tracker.contractId ||
      link.updatedAt !== lease.projectContractUpdatedAt
    ) {
      return { status: "stale" as const };
    }
    const instance =
      args.instance && isFreshObservation(args.instance, tracker.lastGoodInstance)
        ? args.instance
        : undefined;
    let code =
      args.code && isFreshObservation(args.code, tracker.lastGoodCode) ? args.code : undefined;
    const effectiveInstance = instance ?? tracker.lastGoodInstance;
    if (
      code &&
      effectiveInstance &&
      effectiveInstance.observedLedger >= code.observedLedger &&
      effectiveInstance.wasmHash !== code.wasmHash
    ) {
      code = undefined;
    }
    const outcome = outcomeAfterMerge(args.outcome, instance !== undefined, code !== undefined);
    const scheduled = lease.source === "scheduled";
    const consecutiveUnavailable =
      outcome === "unavailable" ? (tracker.consecutiveUnavailable ?? 0) + 1 : 0;
    const nextCheckAt =
      outcome === "unavailable"
        ? now +
          (consecutiveUnavailable === 1
            ? INITIAL_CHECK_DELAY_MS
            : consecutiveUnavailable === 2
              ? SECOND_FAILURE_DELAY_MS
              : MAX_FAILURE_DELAY_MS)
        : now + INITIAL_CHECK_DELAY_MS;
    const warningEvaluation = updateContractOpsWarningEvaluation(
      tracker.warningEvaluation,
      project.contractOpsWarningPolicy ?? { thresholdLedgers: null, revision: 0 },
      {
        instance: instance ?? tracker.lastGoodInstance,
        code: code ?? tracker.lastGoodCode,
        outcome,
      },
      now,
    );
    await ctx.db.patch(tracker._id, {
      latestAttempt: { outcome, attemptedAt: lease.claimedAt },
      refreshLease: undefined,
      ...(scheduled ? { consecutiveUnavailable, nextCheckAt } : {}),
      ...(instance ? { lastGoodInstance: instance } : {}),
      ...(code ? { lastGoodCode: code } : {}),
      ...(warningEvaluation ? { warningEvaluation } : {}),
      updatedAt: now,
    });
    return { status: "completed" as const, trackerId: tracker._id };
  },
});
