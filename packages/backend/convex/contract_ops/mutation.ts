import { assertValidContractId } from "@repo/stellar/validation";
import { ConvexError, v } from "convex/values";

import { internalMutation, mutation } from "../_generated/server";
import { requireProjectRole } from "../playground_projects/helpers";
import { contractOpsWarningSettingsValidator } from "./schema";

const MAX_WARNING_THRESHOLD_LEDGERS = 1_000_000;
const INITIAL_CHECK_DELAY_MS = 120_000;
const LEGACY_ENROLLMENT_BATCH_SIZE = 25;

export const updateWarningSettings = mutation({
  args: {
    projectId: v.id("projects"),
    thresholdLedgers: v.union(v.number(), v.null()),
  },
  returns: contractOpsWarningSettingsValidator,
  handler: async (ctx, args) => {
    let access;
    try {
      access = await requireProjectRole(ctx, args.projectId, "editor");
    } catch {
      throw new Error("Project unavailable");
    }

    const thresholdLedgers = args.thresholdLedgers;
    if (
      thresholdLedgers !== null &&
      (!Number.isSafeInteger(thresholdLedgers) ||
        thresholdLedgers < 0 ||
        thresholdLedgers > MAX_WARNING_THRESHOLD_LEDGERS)
    ) {
      throw new ConvexError("Threshold must be a whole number from 0 to 1,000,000 ledgers");
    }

    const currentPolicy = access.project.contractOpsWarningPolicy;
    const current = {
      thresholdLedgers: currentPolicy?.thresholdLedgers ?? null,
      revision: currentPolicy?.revision ?? 0,
    };
    if (current.thresholdLedgers === thresholdLedgers) return current;

    const settings = { thresholdLedgers, revision: current.revision + 1 };
    await ctx.db.patch(args.projectId, { contractOpsWarningPolicy: settings });
    return settings;
  },
});

/** Make one bounded batch of legacy trackers eligible for scheduled checking. */
export const enrollLegacyTrackers = internalMutation({
  args: {},
  returns: v.object({ enrolled: v.number() }),
  handler: async (ctx) => {
    const trackers = await ctx.db
      .query("contractOpsTrackers")
      .withIndex("by_next_check_at", (q) => q.eq("nextCheckAt", undefined))
      .take(LEGACY_ENROLLMENT_BATCH_SIZE);

    if (trackers.length === 0) return { enrolled: 0 };

    const nextCheckAt = Date.now() + INITIAL_CHECK_DELAY_MS;
    for (const tracker of trackers) {
      await ctx.db.patch(tracker._id, { nextCheckAt });
    }

    return { enrolled: trackers.length };
  },
});

export const startTracking = internalMutation({
  args: {
    projectId: v.id("projects"),
    projectContractId: v.id("projectContracts"),
  },
  returns: v.id("contractOpsTrackers"),
  handler: async (ctx, args) => {
    await requireProjectRole(ctx, args.projectId, "editor");

    const projectContract = await ctx.db.get(args.projectContractId);
    if (!projectContract || projectContract.projectId !== args.projectId) {
      throw new Error("Active project contract unavailable");
    }
    if (projectContract.status !== "active") {
      throw new Error("Only active project contracts can be tracked");
    }

    const contractId = assertValidContractId(projectContract.contractId);
    const existingTrackers = await ctx.db
      .query("contractOpsTrackers")
      .withIndex("by_project_id_and_contract_id", (q) =>
        q.eq("projectId", args.projectId).eq("contractId", contractId),
      )
      .take(2);

    if (existingTrackers.length > 1) {
      throw new Error("Multiple ContractOps trackers exist for this project contract");
    }

    const existingTracker = existingTrackers[0];
    if (existingTracker) {
      if (existingTracker.projectContractId !== projectContract._id) {
        throw new Error("Untrack the previous project contract before tracking this link");
      }
      return existingTracker._id;
    }

    const now = Date.now();
    const nextCheckAt = now + INITIAL_CHECK_DELAY_MS;
    return await ctx.db.insert("contractOpsTrackers", {
      projectId: args.projectId,
      projectContractId: projectContract._id,
      contractId,
      network: "testnet",
      createdAt: now,
      updatedAt: now,
      nextCheckAt,
    });
  },
});

export const stopTracking = mutation({
  args: {
    projectId: v.id("projects"),
    trackerId: v.id("contractOpsTrackers"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireProjectRole(ctx, args.projectId, "editor");

    const tracker = await ctx.db.get(args.trackerId);
    if (!tracker) return null;
    if (tracker.projectId !== args.projectId) throw new Error("Tracker unavailable");

    await ctx.db.delete(tracker._id);
    return null;
  },
});
