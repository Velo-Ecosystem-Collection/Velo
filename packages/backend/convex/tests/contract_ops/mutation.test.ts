/// <reference types="vite/client" />

import { Keypair } from "@repo/stellar";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import type { Id } from "../../_generated/dataModel";

import { api, internal } from "../../_generated/api";
import schema from "../../schema";

const modules = import.meta.glob("../../**/*.ts");
const NOW = 1_797_494_400_000;
const OWNER = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";
const CONTRACT_ID = "CC7RENKPGXGF6MMEMGJ4YWUBOBGQYOCGG33PNSONQF56UMMAQ22TWH6R";

function asWallet(t: ReturnType<typeof convexTest>, address: string) {
  return t.withIdentity({
    subject: address,
    issuer: "http://localhost:3000",
    tokenIdentifier: `http://localhost:3000|${address}`,
  });
}

async function createProject(
  t: ReturnType<typeof convexTest>,
  slug: string,
  ownerAddress = OWNER,
): Promise<Id<"projects">> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("projects", {
      name: slug,
      slug,
      description: "ContractOps mutation test project",
      metadataJson: "{}",
      metadataHash: "0".repeat(64),
      ownerAddress,
      status: "draft",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
}

async function createProjectContract(
  t: ReturnType<typeof convexTest>,
  projectId: Id<"projects">,
  overrides: Partial<{
    contractId: string;
    status: "pending_add" | "active" | "pending_remove" | "contract_error" | "stale";
  }> = {},
): Promise<Id<"projectContracts">> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("projectContracts", {
      projectId,
      ownerAddress: OWNER,
      registryProjectId: 1,
      contractId: overrides.contractId ?? CONTRACT_ID,
      status: overrides.status ?? "active",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
}

test("owners and editors can start tracking an active project contract", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-start-roles");
  const projectContractId = await createProjectContract(t, projectId);
  const editorAddress = Keypair.random().publicKey();

  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: editorAddress,
      role: "editor",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  const args = { projectId, projectContractId };
  const ownerTrackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    args,
  );
  const editorTrackerId = await asWallet(t, editorAddress).mutation(
    internal.contract_ops.mutation.startTracking,
    args,
  );

  expect(editorTrackerId).toBe(ownerTrackerId);
  const tracker = await t.run(
    async (ctx) => await ctx.db.get("contractOpsTrackers", ownerTrackerId),
  );
  expect(tracker).toMatchObject({
    projectId,
    projectContractId,
    contractId: CONTRACT_ID,
    network: "testnet",
    createdAt: expect.any(Number),
    updatedAt: expect.any(Number),
  });
  expect(tracker?.latestAttempt).toBeUndefined();
});

test("retries and concurrent starts converge on one tracker", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-start-idempotent");
  const projectContractId = await createProjectContract(t, projectId);
  const owner = asWallet(t, OWNER);
  const args = { projectId, projectContractId };

  const trackerIds = await Promise.all(
    Array.from({ length: 5 }, () =>
      owner.mutation(internal.contract_ops.mutation.startTracking, args),
    ),
  );

  expect(new Set(trackerIds).size).toBe(1);
  const trackers = await t.run(
    async (ctx) =>
      await ctx.db
        .query("contractOpsTrackers")
        .withIndex("by_project_id_and_contract_id", (q) =>
          q.eq("projectId", projectId).eq("contractId", CONTRACT_ID),
        )
        .take(2),
  );
  expect(trackers).toHaveLength(1);
});

test("retry returns the existing tracker without changing observations or timestamps", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-start-preserve");
  const projectContractId = await createProjectContract(t, projectId);
  const trackerId = await t.run(
    async (ctx) =>
      await ctx.db.insert("contractOpsTrackers", {
        projectId,
        projectContractId,
        contractId: CONTRACT_ID,
        network: "testnet",
        latestAttempt: { outcome: "unavailable", attemptedAt: NOW + 10 },
        lastGoodInstance: {
          liveUntilLedgerSeq: 120,
          observedLedger: 100,
          observedAt: NOW,
          wasmHash: "a".repeat(64),
        },
        createdAt: NOW,
        updatedAt: NOW + 10,
      }),
  );

  const returnedId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    {
      projectId,
      projectContractId,
    },
  );
  const tracker = await t.run(async (ctx) => await ctx.db.get("contractOpsTrackers", trackerId));

  expect(returnedId).toBe(trackerId);
  expect(tracker?.updatedAt).toBe(NOW + 10);
  expect(tracker?.latestAttempt).toEqual({ outcome: "unavailable", attemptedAt: NOW + 10 });
  expect(tracker?.lastGoodInstance?.liveUntilLedgerSeq).toBe(120);
});

test("unauthenticated callers, viewers, and outsiders cannot start tracking", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-start-access");
  const projectContractId = await createProjectContract(t, projectId);
  const viewerAddress = Keypair.random().publicKey();
  const args = { projectId, projectContractId };

  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: viewerAddress,
      role: "viewer",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  await expect(t.mutation(internal.contract_ops.mutation.startTracking, args)).rejects.toThrow(
    "Not authenticated",
  );
  await expect(
    asWallet(t, viewerAddress).mutation(internal.contract_ops.mutation.startTracking, args),
  ).rejects.toThrow("Editor access required");
  await expect(
    asWallet(t, Keypair.random().publicKey()).mutation(
      internal.contract_ops.mutation.startTracking,
      args,
    ),
  ).rejects.toThrow("Unauthorized");

  const trackers = await t.run(
    async (ctx) =>
      await ctx.db
        .query("contractOpsTrackers")
        .withIndex("by_project_id_and_contract_id", (q) => q.eq("projectId", projectId))
        .take(2),
  );
  expect(trackers).toHaveLength(0);
});

test("retired projects, missing links, foreign links, inactive links, and malformed IDs fail closed", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-start-boundaries");
  const otherProjectId = await createProject(
    t,
    "contractops-start-other",
    Keypair.random().publicKey(),
  );
  const activeLinkId = await createProjectContract(t, projectId);
  const foreignLinkId = await createProjectContract(t, otherProjectId);
  const inactiveLinkId = await createProjectContract(t, projectId, { status: "pending_add" });
  const malformedLinkId = await createProjectContract(t, projectId, {
    contractId: "not-a-contract",
  });
  const deletedLinkId = await createProjectContract(t, projectId);
  await t.run(async (ctx) => {
    await ctx.db.delete("projectContracts", deletedLinkId);
    await ctx.db.patch(projectId, { retiredAt: NOW });
  });

  await expect(
    owner.mutation(internal.contract_ops.mutation.startTracking, {
      projectId,
      projectContractId: activeLinkId,
    }),
  ).rejects.toThrow("Project is retired");

  const activeProjectId = await createProject(t, "contractops-start-active-project");
  const activeProjectOwner = asWallet(t, OWNER);
  await expect(
    activeProjectOwner.mutation(internal.contract_ops.mutation.startTracking, {
      projectId: activeProjectId,
      projectContractId: deletedLinkId,
    }),
  ).rejects.toThrow("Active project contract unavailable");
  await expect(
    activeProjectOwner.mutation(internal.contract_ops.mutation.startTracking, {
      projectId: activeProjectId,
      projectContractId: foreignLinkId,
    }),
  ).rejects.toThrow("Active project contract unavailable");
  await expect(
    activeProjectOwner.mutation(internal.contract_ops.mutation.startTracking, {
      projectId: activeProjectId,
      projectContractId: inactiveLinkId,
    }),
  ).rejects.toThrow("Active project contract unavailable");
  await expect(
    activeProjectOwner.mutation(internal.contract_ops.mutation.startTracking, {
      projectId: activeProjectId,
      projectContractId: malformedLinkId,
    }),
  ).rejects.toThrow();
});

test("a recreated Registry link requires removal of its previous tracker first", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-start-recreated-link");
  const previousLinkId = await createProjectContract(t, projectId);
  const newLinkId = await createProjectContract(t, projectId);

  await t.run(async (ctx) => {
    await ctx.db.insert("contractOpsTrackers", {
      projectId,
      projectContractId: previousLinkId,
      contractId: CONTRACT_ID,
      network: "testnet",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  await expect(
    asWallet(t, OWNER).mutation(internal.contract_ops.mutation.startTracking, {
      projectId,
      projectContractId: newLinkId,
    }),
  ).rejects.toThrow("Untrack the previous project contract before tracking this link");
});

test("owners and editors can untrack without deleting the official Registry link", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-stop-roles");
  const projectContractId = await createProjectContract(t, projectId);
  const editorAddress = Keypair.random().publicKey();
  const trackerId = await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: editorAddress,
      role: "editor",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return await ctx.db.insert("contractOpsTrackers", {
      projectId,
      projectContractId,
      contractId: CONTRACT_ID,
      network: "testnet",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  await asWallet(t, editorAddress).mutation(api.contract_ops.mutation.stopTracking, {
    projectId,
    trackerId,
  });

  expect(await t.run(async (ctx) => await ctx.db.get(trackerId))).toBeNull();
  expect(await t.run(async (ctx) => await ctx.db.get(projectContractId))).not.toBeNull();
});

test("repeated and concurrent untracking is safe and a stale retry preserves a new tracker", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-stop-idempotent");
  const projectContractId = await createProjectContract(t, projectId);
  const owner = asWallet(t, OWNER);
  const oldTrackerId = await t.run(
    async (ctx) =>
      await ctx.db.insert("contractOpsTrackers", {
        projectId,
        projectContractId,
        contractId: CONTRACT_ID,
        network: "testnet",
        createdAt: NOW,
        updatedAt: NOW,
      }),
  );
  const args = { projectId, trackerId: oldTrackerId };

  await Promise.all(
    Array.from({ length: 5 }, () => owner.mutation(api.contract_ops.mutation.stopTracking, args)),
  );
  await owner.mutation(api.contract_ops.mutation.stopTracking, args);

  const replacementTrackerId = await owner.mutation(internal.contract_ops.mutation.startTracking, {
    projectId,
    projectContractId,
  });
  await owner.mutation(api.contract_ops.mutation.stopTracking, args);

  expect(replacementTrackerId).not.toBe(oldTrackerId);
  expect(await t.run(async (ctx) => await ctx.db.get(replacementTrackerId))).not.toBeNull();
});

test("untracking permits cleanup after the official link is removed and recreated", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-stop-recreated-link");
  const oldProjectContractId = await createProjectContract(t, projectId);
  const newProjectContractId = await createProjectContract(t, projectId);
  const trackerId = await t.run(async (ctx) => {
    await ctx.db.delete("projectContracts", oldProjectContractId);
    return await ctx.db.insert("contractOpsTrackers", {
      projectId,
      projectContractId: oldProjectContractId,
      contractId: CONTRACT_ID,
      network: "testnet",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
  const owner = asWallet(t, OWNER);

  await owner.mutation(api.contract_ops.mutation.stopTracking, { projectId, trackerId });
  const newTrackerId = await owner.mutation(internal.contract_ops.mutation.startTracking, {
    projectId,
    projectContractId: newProjectContractId,
  });

  expect(await t.run(async (ctx) => await ctx.db.get(newTrackerId))).not.toBeNull();
});

test("untracking rejects unauthorized, retired, foreign, and invalid tracker requests", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-stop-boundaries");
  const foreignProjectId = await createProject(t, "contractops-stop-foreign");
  const projectContractId = await createProjectContract(t, projectId);
  const foreignProjectContractId = await createProjectContract(t, foreignProjectId);
  const trackerId = await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: Keypair.random().publicKey(),
      role: "viewer",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return await ctx.db.insert("contractOpsTrackers", {
      projectId,
      projectContractId,
      contractId: CONTRACT_ID,
      network: "testnet",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
  const args = { projectId, trackerId };

  await expect(t.mutation(api.contract_ops.mutation.stopTracking, args)).rejects.toThrow(
    "Not authenticated",
  );
  await expect(
    asWallet(t, Keypair.random().publicKey()).mutation(
      api.contract_ops.mutation.stopTracking,
      args,
    ),
  ).rejects.toThrow("Unauthorized");
  await expect(
    asWallet(t, OWNER).mutation(api.contract_ops.mutation.stopTracking, {
      projectId,
      trackerId: foreignProjectContractId as unknown as Id<"contractOpsTrackers">,
    }),
  ).rejects.toThrow();
  await expect(
    asWallet(t, OWNER).mutation(api.contract_ops.mutation.stopTracking, {
      ...args,
      trackerId: "invalid" as Id<"contractOpsTrackers">,
    }),
  ).rejects.toThrow();
  await expect(
    asWallet(t, OWNER).mutation(api.contract_ops.mutation.stopTracking, {
      projectId: foreignProjectId,
      trackerId,
    }),
  ).rejects.toThrow("Tracker unavailable");

  await t.run(async (ctx) => await ctx.db.patch(projectId, { retiredAt: NOW }));
  await expect(
    asWallet(t, OWNER).mutation(api.contract_ops.mutation.stopTracking, args),
  ).rejects.toThrow("Project is retired");
  expect(await t.run(async (ctx) => await ctx.db.get(trackerId))).not.toBeNull();
});
