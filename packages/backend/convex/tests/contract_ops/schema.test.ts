/// <reference types="vite/client" />

import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import type { Id } from "../../_generated/dataModel";

import schema from "../../schema";

const modules = import.meta.glob("../../**/*.ts");
const NOW = 1_797_494_400_000;
const OWNER = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";
const CONTRACT_ID = "CC7RENKPGXGF6MMEMGJ4YWUBOBGQYOCGG33PNSONQF56UMMAQ22TWH6R";
const WASM_HASH = "a".repeat(64);

async function createProject(
  t: ReturnType<typeof convexTest>,
  slug: string,
): Promise<Id<"projects">> {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("projects", {
      name: slug,
      slug,
      description: "ContractOps schema test project",
      metadataJson: "{}",
      metadataHash: "0".repeat(64),
      ownerAddress: OWNER,
      status: "draft",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
}

async function createProjectContract(t: ReturnType<typeof convexTest>, projectId: Id<"projects">) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("projectContracts", {
      projectId,
      ownerAddress: OWNER,
      registryProjectId: 1,
      contractId: CONTRACT_ID,
      status: "active",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
}

test("a tracker can be created before its first observation", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-unobserved");
  const projectContractId = await createProjectContract(t, projectId);

  const tracker = await t.run(async (ctx) => {
    const trackerId = await ctx.db.insert("contractOpsTrackers", {
      projectId,
      projectContractId,
      contractId: CONTRACT_ID,
      network: "testnet",
      createdAt: NOW,
      updatedAt: NOW,
    });
    return await ctx.db.get("contractOpsTrackers", trackerId);
  });

  expect(tracker).toMatchObject({
    projectId,
    projectContractId,
    contractId: CONTRACT_ID,
    network: "testnet",
  });
  expect(tracker?.latestAttempt).toBeUndefined();
  expect(tracker?.lastGoodInstance).toBeUndefined();
  expect(tracker?.lastGoodCode).toBeUndefined();
});

test("partial and failed attempts preserve independent last good observations", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-partial");
  const projectContractId = await createProjectContract(t, projectId);
  const instance = {
    liveUntilLedgerSeq: 100,
    observedLedger: 80,
    observedAt: NOW,
    wasmHash: WASM_HASH,
  };
  const code = {
    liveUntilLedgerSeq: 120,
    observedLedger: 81,
    observedAt: NOW + 1,
    wasmHash: WASM_HASH,
  };

  const trackerId = await t.run(async (ctx) => {
    return await ctx.db.insert("contractOpsTrackers", {
      projectId,
      projectContractId,
      contractId: CONTRACT_ID,
      network: "testnet",
      latestAttempt: { outcome: "code_only", attemptedAt: NOW + 2 },
      lastGoodInstance: instance,
      lastGoodCode: code,
      createdAt: NOW,
      updatedAt: NOW + 2,
    });
  });

  const stored = await t.run(async (ctx) => {
    await ctx.db.patch(trackerId, {
      latestAttempt: { outcome: "unavailable", attemptedAt: NOW + 3 },
      updatedAt: NOW + 3,
    });
    return await ctx.db.get("contractOpsTrackers", trackerId);
  });

  expect(stored?.latestAttempt).toEqual({ outcome: "unavailable", attemptedAt: NOW + 3 });
  expect(stored?.lastGoodInstance).toEqual(instance);
  expect(stored?.lastGoodCode).toEqual(code);
});

test("the project and contract index scopes identical contract IDs to each project", async () => {
  const t = convexTest(schema, modules);
  const firstProjectId = await createProject(t, "contractops-first");
  const secondProjectId = await createProject(t, "contractops-second");
  const firstLinkId = await createProjectContract(t, firstProjectId);
  const secondLinkId = await createProjectContract(t, secondProjectId);

  await t.run(async (ctx) => {
    await ctx.db.insert("contractOpsTrackers", {
      projectId: firstProjectId,
      projectContractId: firstLinkId,
      contractId: CONTRACT_ID,
      network: "testnet",
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert("contractOpsTrackers", {
      projectId: secondProjectId,
      projectContractId: secondLinkId,
      contractId: CONTRACT_ID,
      network: "testnet",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  const [first, second] = await Promise.all([
    t.run(
      async (ctx) =>
        await ctx.db
          .query("contractOpsTrackers")
          .withIndex("by_project_id_and_contract_id", (q) =>
            q.eq("projectId", firstProjectId).eq("contractId", CONTRACT_ID),
          )
          .unique(),
    ),
    t.run(
      async (ctx) =>
        await ctx.db
          .query("contractOpsTrackers")
          .withIndex("by_project_id_and_contract_id", (q) =>
            q.eq("projectId", secondProjectId).eq("contractId", CONTRACT_ID),
          )
          .unique(),
    ),
  ]);

  expect(first?.projectId).toBe(firstProjectId);
  expect(second?.projectId).toBe(secondProjectId);
});

test("tracker validation rejects unsupported networks and attempt outcomes", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-invalid");
  const projectContractId = await createProjectContract(t, projectId);

  await expect(
    t.run(
      async (ctx) =>
        await ctx.db.insert("contractOpsTrackers", {
          projectId,
          projectContractId,
          contractId: CONTRACT_ID,
          network: "mainnet" as "testnet",
          createdAt: NOW,
          updatedAt: NOW,
        }),
    ),
  ).rejects.toThrow();

  await expect(
    t.run(
      async (ctx) =>
        await ctx.db.insert("contractOpsTrackers", {
          projectId,
          projectContractId,
          contractId: CONTRACT_ID,
          network: "testnet",
          latestAttempt: { outcome: "archived" as "unsupported", attemptedAt: NOW },
          createdAt: NOW,
          updatedAt: NOW,
        }),
    ),
  ).rejects.toThrow();
});
