import { assertValidContractId } from "@repo/stellar/validation";
import { v } from "convex/values";

import { internalMutation, mutation } from "../_generated/server";
import { requireProjectRole } from "../playground_projects/helpers";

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
    return await ctx.db.insert("contractOpsTrackers", {
      projectId: args.projectId,
      projectContractId: projectContract._id,
      contractId,
      network: "testnet",
      createdAt: now,
      updatedAt: now,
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
