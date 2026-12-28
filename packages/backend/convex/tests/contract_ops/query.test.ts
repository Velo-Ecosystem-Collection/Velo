/// <reference types="vite/client" />

import { Keypair } from "@repo/stellar";
import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import type { Id } from "../../_generated/dataModel";

import { api } from "../../_generated/api";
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
      description: "ContractOps query test project",
      metadataJson: "{}",
      metadataHash: "0".repeat(64),
      ownerAddress,
      status: "draft",
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
}

async function createTracker(
  t: ReturnType<typeof convexTest>,
  projectId: Id<"projects">,
  contractId: string,
  observed = false,
) {
  return await t.run(async (ctx) => {
    const projectContractId = await ctx.db.insert("projectContracts", {
      projectId,
      ownerAddress: OWNER,
      registryProjectId: 1,
      contractId,
      status: "active",
      createdAt: NOW,
      updatedAt: NOW,
    });
    const trackerId = await ctx.db.insert("contractOpsTrackers", {
      projectId,
      projectContractId,
      contractId,
      network: "testnet",
      ...(observed
        ? {
            latestAttempt: { outcome: "unavailable" as const, attemptedAt: NOW + 1 },
            lastGoodInstance: {
              liveUntilLedgerSeq: 120,
              observedLedger: 100,
              observedAt: NOW,
              wasmHash: "a".repeat(64),
            },
          }
        : {}),
      createdAt: NOW,
      updatedAt: NOW,
    });
    return { trackerId, projectContractId };
  });
}

async function createExtensionPreparation(
  t: ReturnType<typeof convexTest>,
  projectId: Id<"projects">,
  trackerId: Id<"contractOpsTrackers">,
  projectContractId: Id<"projectContracts">,
  options: {
    claimedAt?: number;
    status?: "pending" | "duplicate" | "confirmed" | "failed" | "rejected" | "unknown" | "not_sent";
    entryKind?: "instance" | "code";
    contractId?: string;
    expiresAt?: number;
    includeEvidence?: boolean;
    includeIntent?: boolean;
  } = {},
) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("contractOpsExtensionPreparations", {
      projectId,
      trackerId,
      projectContractId,
      projectContractUpdatedAt: NOW,
      contractId: options.contractId ?? CONTRACT_ID,
      sourceAddress: OWNER,
      network: "testnet",
      entryKind: options.entryKind ?? "instance",
      ledgerKeyXdr: "private-ledger-key-xdr",
      baseline: {
        liveUntilLedgerSeq: 500,
        observedLedger: 100,
        observedAt: NOW,
        wasmHash: "a".repeat(64),
        remainingLedgers: 400,
      },
      preparedHash: "b".repeat(64),
      expiresAt: options.expiresAt ?? NOW + 60_000,
      ...(options.includeIntent
        ? {
            intent: {
              extendTo: 1_000,
              simulationLedger: 101,
              inclusionFeeStroops: 100,
              resourceFeeStroops: "200",
              totalFeeStroops: 300,
            },
          }
        : {}),
      ...(options.claimedAt !== undefined ? { claimedAt: options.claimedAt } : {}),
      ...(options.status ? { submissionStatus: options.status } : {}),
      ...(options.status === "confirmed" || options.status === "failed"
        ? { inclusionLedger: 110 }
        : {}),
      ...(options.includeEvidence
        ? {
            verifiedObservation: {
              liveUntilLedgerSeq: 1_500,
              observedLedger: 110,
              observedAt: NOW + 1,
              wasmHash: "a".repeat(64),
              remainingLedgers: 1_390,
            },
          }
        : {}),
    });
  });
}

test("owners, editors, and viewers can read only their project's tracker projection", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const editorAddress = Keypair.random().publicKey();
  const viewerAddress = Keypair.random().publicKey();
  const projectId = await createProject(t, "contractops-query-roles");
  const otherProjectId = await createProject(
    t,
    "contractops-query-same-contract",
    Keypair.random().publicKey(),
  );
  const editor = asWallet(t, editorAddress);
  const viewer = asWallet(t, viewerAddress);
  const { trackerId, projectContractId } = await createTracker(t, projectId, CONTRACT_ID, true);
  await createTracker(t, otherProjectId, CONTRACT_ID);

  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: editorAddress,
      role: "editor",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: viewerAddress,
      role: "viewer",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  const paginationOpts = { numItems: 10, cursor: null };
  const results = await Promise.all(
    [owner, editor, viewer].map((wallet) =>
      wallet.query(api.contract_ops.query.listByProject, { projectId, paginationOpts }),
    ),
  );
  for (const result of results) {
    expect(result.page).toEqual([
      {
        trackerId,
        projectContractId,
        contractId: CONTRACT_ID,
        network: "testnet",
        linkEligible: true,
        warningEvaluationPending: false,
        warnings: {},
        latestAttempt: { outcome: "unavailable", attemptedAt: NOW + 1 },
        lastGoodInstance: {
          liveUntilLedgerSeq: 120,
          observedLedger: 100,
          observedAt: NOW,
          wasmHash: "a".repeat(64),
        },
        lastGoodCode: undefined,
      },
    ]);
    expect(result.page[0]).not.toHaveProperty("projectId");
    expect(result.page[0]).not.toHaveProperty("createdAt");
    expect(result.page[0]).not.toHaveProperty("nextCheckAt");
  }

  const outsider = asWallet(t, Keypair.random().publicKey());
  await expect(
    outsider.query(api.contract_ops.query.listByProject, { projectId, paginationOpts }),
  ).rejects.toThrow("Project unavailable");
  await expect(
    t.query(api.contract_ops.query.listByProject, { projectId, paginationOpts }),
  ).rejects.toThrow("Project unavailable");
});

test("member tracker pages expose only current verified warning slots", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-query-warning-projection");
  const { trackerId } = await createTracker(t, projectId, CONTRACT_ID);
  const currentUntil = NOW + 5 * 60 * 1_000;

  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 20, revision: 4 },
    });
    await ctx.db.patch(trackerId, {
      latestAttempt: { outcome: "success", attemptedAt: NOW },
      lastGoodInstance: {
        liveUntilLedgerSeq: 120,
        observedLedger: 100,
        observedAt: NOW,
        wasmHash: "a".repeat(64),
      },
      lastGoodCode: {
        liveUntilLedgerSeq: 200,
        observedLedger: 100,
        observedAt: NOW,
        wasmHash: "a".repeat(64),
      },
      warningEvaluation: {
        policyRevision: 4,
        instance: {
          policyRevision: 4,
          state: "active",
          firstLowAt: NOW - 60_000,
          lastLowAt: NOW,
        },
        code: {
          policyRevision: 4,
          state: "active",
          firstLowAt: NOW - 30_000,
          lastLowAt: NOW,
        },
      },
      refreshLease: {
        token: "private-lease-token",
        source: "scheduled",
        claimedAt: NOW,
        expiresAt: NOW + 60_000,
        projectContractUpdatedAt: NOW,
      },
      nextCheckAt: NOW + 120_000,
      consecutiveUnavailable: 2,
    });
  });

  const result = await owner.query(api.contract_ops.query.listByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(result.page[0]).toMatchObject({
    linkEligible: true,
    warningEvaluationPending: false,
    warnings: {
      instance: {
        state: "active",
        firstLowAt: NOW - 60_000,
        lastLowAt: NOW,
        currentUntil,
      },
    },
  });
  expect(result.page[0]).not.toHaveProperty("warningEvaluation");
  expect(result.page[0]).not.toHaveProperty("refreshLease");
  expect(result.page[0]).not.toHaveProperty("nextCheckAt");
  expect(result.page[0]).not.toHaveProperty("consecutiveUnavailable");
});

test("changed policies and ineligible Registry links suppress warnings and preserve readings", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-query-warning-suppression");
  const active = await createTracker(t, projectId, CONTRACT_ID);
  const inactive = await createTracker(t, projectId, "C" + "B".repeat(55));
  const observation = {
    liveUntilLedgerSeq: 120,
    observedLedger: 100,
    observedAt: NOW,
    wasmHash: "a".repeat(64),
  };

  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 15, revision: 3 },
    });
    for (const tracker of [active, inactive]) {
      await ctx.db.patch(tracker.trackerId, {
        latestAttempt: { outcome: "success", attemptedAt: NOW },
        lastGoodInstance: observation,
        warningEvaluation: {
          policyRevision: 2,
          instance: {
            policyRevision: 2,
            state: "active",
            firstLowAt: NOW - 60_000,
            lastLowAt: NOW,
          },
        },
      });
    }
    await ctx.db.patch(inactive.projectContractId, { status: "stale" });
  });

  const result = await owner.query(api.contract_ops.query.listByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  const activeResult = result.page.find((tracker) => tracker.trackerId === active.trackerId);
  const inactiveResult = result.page.find((tracker) => tracker.trackerId === inactive.trackerId);

  expect(activeResult).toMatchObject({
    linkEligible: true,
    warningEvaluationPending: true,
    warnings: {},
    lastGoodInstance: observation,
  });
  expect(inactiveResult).toMatchObject({
    linkEligible: false,
    warningEvaluationPending: false,
    warnings: {},
    lastGoodInstance: observation,
  });
});

test("zero threshold includes exact zero and clearing the policy suppresses warnings", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-query-zero-warning");
  const { trackerId } = await createTracker(t, projectId, CONTRACT_ID);

  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 0, revision: 1 },
    });
    await ctx.db.patch(trackerId, {
      latestAttempt: { outcome: "success", attemptedAt: NOW },
      lastGoodInstance: {
        liveUntilLedgerSeq: 100,
        observedLedger: 100,
        observedAt: NOW,
        wasmHash: "a".repeat(64),
      },
      warningEvaluation: {
        policyRevision: 1,
        instance: {
          policyRevision: 1,
          state: "active",
          firstLowAt: NOW,
          lastLowAt: NOW,
        },
      },
    });
  });

  const read = () =>
    owner.query(api.contract_ops.query.listByProject, {
      projectId,
      paginationOpts: { numItems: 10, cursor: null },
    });

  await expect(read()).resolves.toMatchObject({
    page: [
      {
        warningEvaluationPending: false,
        warnings: {
          instance: {
            state: "active",
            firstLowAt: NOW,
            lastLowAt: NOW,
            currentUntil: NOW + 5 * 60 * 1_000,
          },
        },
      },
    ],
  });

  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: null, revision: 2 },
    });
  });
  await expect(read()).resolves.toMatchObject({
    page: [
      {
        linkEligible: true,
        warningEvaluationPending: false,
        warnings: {},
        lastGoodInstance: {
          liveUntilLedgerSeq: 100,
          observedLedger: 100,
          observedAt: NOW,
        },
      },
    ],
  });
});

test("missing or mismatched Registry links suppress warnings without hiding observations", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-query-missing-link");
  const otherProjectId = await createProject(
    t,
    "contractops-query-mismatched-link",
    Keypair.random().publicKey(),
  );
  const missing = await createTracker(t, projectId, CONTRACT_ID);
  const mismatched = await createTracker(t, projectId, "C" + "B".repeat(55));
  const foreign = await createTracker(t, otherProjectId, "C" + "D".repeat(55));
  const observation = {
    liveUntilLedgerSeq: 110,
    observedLedger: 100,
    observedAt: NOW,
    wasmHash: "b".repeat(64),
  };

  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 10, revision: 1 },
    });
    for (const tracker of [missing, mismatched]) {
      await ctx.db.patch(tracker.trackerId, {
        latestAttempt: { outcome: "success", attemptedAt: NOW },
        lastGoodInstance: observation,
        warningEvaluation: {
          policyRevision: 1,
          instance: {
            policyRevision: 1,
            state: "active",
            firstLowAt: NOW,
            lastLowAt: NOW,
          },
        },
      });
    }
    await ctx.db.patch(mismatched.trackerId, { projectContractId: foreign.projectContractId });
    await ctx.db.delete("projectContracts", missing.projectContractId);
  });

  const result = await owner.query(api.contract_ops.query.listByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(result.page).toHaveLength(2);
  for (const tracker of result.page) {
    expect(tracker.linkEligible).toBe(false);
    expect(tracker.warningEvaluationPending).toBe(false);
    expect(tracker.warnings).toEqual({});
    expect(tracker.lastGoodInstance).toEqual(observation);
  }
});

test("warning settings default to disabled and are readable by project members", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const editorAddress = Keypair.random().publicKey();
  const viewerAddress = Keypair.random().publicKey();
  const projectId = await createProject(t, "contractops-warning-settings");
  const disabledProjectId = await createProject(t, "contractops-warning-disabled");
  const clearedProjectId = await createProject(t, "contractops-warning-cleared");
  const editor = asWallet(t, editorAddress);
  const viewer = asWallet(t, viewerAddress);

  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 0, revision: 2 },
    });
    await ctx.db.patch(clearedProjectId, {
      contractOpsWarningPolicy: { thresholdLedgers: null, revision: 3 },
    });
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: editorAddress,
      role: "editor",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: viewerAddress,
      role: "viewer",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  for (const wallet of [owner, editor, viewer]) {
    await expect(
      wallet.query(api.contract_ops.query.getWarningSettings, { projectId }),
    ).resolves.toEqual({ thresholdLedgers: 0, revision: 2 });
  }
  await expect(
    owner.query(api.contract_ops.query.getWarningSettings, { projectId: disabledProjectId }),
  ).resolves.toEqual({ thresholdLedgers: null, revision: 0 });
  await expect(
    owner.query(api.contract_ops.query.getWarningSettings, { projectId: clearedProjectId }),
  ).resolves.toEqual({ thresholdLedgers: null, revision: 3 });
});

test("warning settings deny anonymous, foreign, retired, and missing project reads", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-warning-private");
  const foreignProjectId = await createProject(
    t,
    "contractops-warning-foreign",
    Keypair.random().publicKey(),
  );
  const retiredProjectId = await createProject(t, "contractops-warning-retired");
  const missingProjectId = await createProject(t, "contractops-warning-missing");

  await t.run(async (ctx) => {
    await ctx.db.patch(retiredProjectId, { retiredAt: NOW });
    await ctx.db.delete("projects", missingProjectId);
  });

  for (const inaccessibleProjectId of [foreignProjectId, retiredProjectId, missingProjectId]) {
    await expect(
      owner.query(api.contract_ops.query.getWarningSettings, {
        projectId: inaccessibleProjectId,
      }),
    ).rejects.toThrow("Project unavailable");
  }
  await expect(t.query(api.contract_ops.query.getWarningSettings, { projectId })).rejects.toThrow(
    "Project unavailable",
  );
});

test("owners and editors save, clear, and revise warning thresholds", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const editorAddress = Keypair.random().publicKey();
  const projectId = await createProject(t, "contractops-warning-writes");
  const editor = asWallet(t, editorAddress);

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

  const update = (thresholdLedgers: number | null) =>
    owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
      projectId,
      thresholdLedgers,
    });

  await expect(update(0)).resolves.toEqual({ thresholdLedgers: 0, revision: 1 });
  await expect(update(0)).resolves.toEqual({ thresholdLedgers: 0, revision: 1 });
  await expect(
    editor.mutation(api.contract_ops.mutation.updateWarningSettings, {
      projectId,
      thresholdLedgers: 1_000_000,
    }),
  ).resolves.toEqual({ thresholdLedgers: 1_000_000, revision: 2 });
  await expect(update(null)).resolves.toEqual({ thresholdLedgers: null, revision: 3 });
  await expect(update(null)).resolves.toEqual({ thresholdLedgers: null, revision: 3 });
  await expect(update(25)).resolves.toEqual({ thresholdLedgers: 25, revision: 4 });
  await expect(Promise.all([update(30), update(30)])).resolves.toEqual([
    { thresholdLedgers: 30, revision: 5 },
    { thresholdLedgers: 30, revision: 5 },
  ]);
});

test("warning threshold writes reject invalid values and unauthorized projects", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const viewerAddress = Keypair.random().publicKey();
  const projectId = await createProject(t, "contractops-warning-write-denials");
  const foreignProjectId = await createProject(
    t,
    "contractops-warning-write-foreign",
    Keypair.random().publicKey(),
  );
  const retiredProjectId = await createProject(t, "contractops-warning-write-retired");

  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: viewerAddress,
      role: "viewer",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.patch(retiredProjectId, { retiredAt: NOW });
  });

  const write = (targetProjectId: Id<"projects">, thresholdLedgers: number | null) =>
    owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
      projectId: targetProjectId,
      thresholdLedgers,
    });

  for (const invalidThreshold of [-1, 1.5, 1_000_001, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(write(projectId, invalidThreshold)).rejects.toThrow(
      "Threshold must be a whole number",
    );
  }
  for (const invalidThreshold of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    await expect(write(projectId, invalidThreshold)).rejects.toThrow();
  }

  await expect(write(foreignProjectId, 10)).rejects.toThrow("Project unavailable");
  await expect(write(retiredProjectId, 10)).rejects.toThrow("Project unavailable");
  await expect(
    asWallet(t, viewerAddress).mutation(api.contract_ops.mutation.updateWarningSettings, {
      projectId,
      thresholdLedgers: 10,
    }),
  ).rejects.toThrow("Project unavailable");
  await expect(
    t.mutation(api.contract_ops.mutation.updateWarningSettings, {
      projectId,
      thresholdLedgers: 10,
    }),
  ).rejects.toThrow("Project unavailable");

  await expect(
    owner.query(api.contract_ops.query.getWarningSettings, { projectId }),
  ).resolves.toEqual({ thresholdLedgers: null, revision: 0 });
});

test("pagination is bounded and traverses more than one page without duplicates", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-query-pages");

  await t.run(async (ctx) => {
    for (let index = 0; index < 105; index += 1) {
      const contractId = `contract-${String(index).padStart(3, "0")}`;
      const projectContractId = await ctx.db.insert("projectContracts", {
        projectId,
        ownerAddress: OWNER,
        registryProjectId: 1,
        contractId,
        status: "active",
        createdAt: NOW + index,
        updatedAt: NOW + index,
      });
      await ctx.db.insert("contractOpsTrackers", {
        projectId,
        projectContractId,
        contractId,
        network: "testnet",
        createdAt: NOW + index,
        updatedAt: NOW + index,
      });
    }
  });

  const pageOne = await owner.query(api.contract_ops.query.listByProject, {
    projectId,
    paginationOpts: { numItems: 100, cursor: null },
  });
  expect(pageOne.page).toHaveLength(100);
  expect(pageOne.isDone).toBe(false);

  const pageTwo = await owner.query(api.contract_ops.query.listByProject, {
    projectId,
    paginationOpts: { numItems: 100, cursor: pageOne.continueCursor },
  });
  expect(pageTwo.page).toHaveLength(5);
  expect(pageTwo.isDone).toBe(true);
  expect([...pageOne.page, ...pageTwo.page].map(({ contractId }) => contractId)).toEqual(
    Array.from({ length: 105 }, (_, index) => `contract-${String(index).padStart(3, "0")}`),
  );
});

test("missing, retired, and other project scopes are unavailable", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-query-retired");
  const otherProjectId = await createProject(
    t,
    "contractops-query-other",
    Keypair.random().publicKey(),
  );
  const deletedProjectId = await createProject(t, "contractops-query-deleted");
  const paginationOpts = { numItems: 10, cursor: null };

  await createTracker(t, otherProjectId, CONTRACT_ID);
  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, { retiredAt: NOW });
    await ctx.db.delete("projects", deletedProjectId);
  });

  await expect(
    owner.query(api.contract_ops.query.listByProject, { projectId, paginationOpts }),
  ).rejects.toThrow("Project unavailable");
  await expect(
    owner.query(api.contract_ops.query.listByProject, {
      projectId: otherProjectId,
      paginationOpts,
    }),
  ).rejects.toThrow("Project unavailable");
  await expect(
    owner.query(api.contract_ops.query.listByProject, {
      projectId: deletedProjectId,
      paginationOpts,
    }),
  ).rejects.toThrow("Project unavailable");
});

test("page sizes outside the bounded integer range are rejected", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-query-invalid-page");

  for (const numItems of [0, 1.5, 101]) {
    await expect(
      owner.query(api.contract_ops.query.listByProject, {
        projectId,
        paginationOpts: { numItems, cursor: null },
      }),
    ).rejects.toThrow("Page size must be between 1 and 100");
  }
});

test("owners, editors, and viewers can page only their project's claimed receipts", async () => {
  const t = convexTest(schema, modules);
  const projectId = await createProject(t, "contractops-receipt-history");
  const otherProjectId = await createProject(
    t,
    "contractops-receipt-history-other",
    Keypair.random().publicKey(),
  );
  const editorAddress = Keypair.random().publicKey();
  const viewerAddress = Keypair.random().publicKey();
  const { trackerId, projectContractId } = await createTracker(t, projectId, CONTRACT_ID);
  const codeTracker = await createTracker(t, projectId, `${CONTRACT_ID.slice(0, -1)}2`);
  const otherTracker = await createTracker(t, otherProjectId, CONTRACT_ID);

  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: editorAddress,
      role: "editor",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert("projectMemberships", {
      projectId,
      walletAddress: viewerAddress,
      role: "viewer",
      addedBy: OWNER,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  const oldestId = await createExtensionPreparation(t, projectId, trackerId, projectContractId, {
    claimedAt: NOW + 1,
    status: "failed",
  });
  const latestId = await createExtensionPreparation(
    t,
    projectId,
    codeTracker.trackerId,
    codeTracker.projectContractId,
    {
      claimedAt: NOW + 3,
      status: "confirmed",
      entryKind: "code",
      contractId: `${CONTRACT_ID.slice(0, -1)}2`,
      includeEvidence: true,
      includeIntent: true,
      expiresAt: NOW - 1,
    },
  );
  await createExtensionPreparation(t, projectId, trackerId, projectContractId, {
    claimedAt: NOW + 2,
  });
  await createExtensionPreparation(t, projectId, trackerId, projectContractId);
  await createExtensionPreparation(
    t,
    otherProjectId,
    otherTracker.trackerId,
    otherTracker.projectContractId,
    { claimedAt: NOW + 4 },
  );

  const paginationOpts = { numItems: 2, cursor: null };
  const owner = asWallet(t, OWNER);
  const editor = asWallet(t, editorAddress);
  const viewer = asWallet(t, viewerAddress);
  const results = await Promise.all(
    [owner, editor, viewer].map((wallet) =>
      wallet.query(api.contract_ops.query.listExtensionReceiptsByProject, {
        projectId,
        paginationOpts,
      }),
    ),
  );

  for (const result of results) {
    expect(result.page).toHaveLength(2);
    expect(result.page.map(({ preparationId }) => preparationId)).toEqual([
      latestId,
      expect.any(String),
    ]);
    expect(result.page[0]).toMatchObject({
      preparationId: latestId,
      trackerId: codeTracker.trackerId,
      contractId: `${CONTRACT_ID.slice(0, -1)}2`,
      network: "testnet",
      entryKind: "code",
      transactionHash: "b".repeat(64),
      status: "confirmed",
      baseline: {
        liveUntilLedgerSeq: 500,
        observedLedger: 100,
        remainingLedgers: 400,
      },
      intent: {
        extendTo: 1_000,
        simulationLedger: 101,
        inclusionFeeStroops: 100,
        resourceFeeStroops: "200",
        totalFeeStroops: 300,
      },
      inclusionLedger: 110,
      verifiedObservation: {
        liveUntilLedgerSeq: 1_500,
        observedLedger: 110,
        remainingLedgers: 1_390,
      },
    });
    expect(result.page[0]).not.toHaveProperty("sourceAddress");
    expect(result.page[0]).not.toHaveProperty("claimedAt");
    expect(result.page[0]).not.toHaveProperty("expiresAt");
    expect(result.page[0]).not.toHaveProperty("ledgerKeyXdr");
    expect(result.page[0]).not.toHaveProperty("projectContractUpdatedAt");
    expect(result.page[0]).not.toHaveProperty("submissionUpdatedAt");
    expect(result.page[0]).not.toHaveProperty("preparedHash");
    expect(result.page[0]).not.toHaveProperty("signedXdr");
    expect(result.page[1]).toMatchObject({ status: "unknown" });
    expect(result.page[1]).not.toHaveProperty("inclusionLedger");
    expect(result.isDone).toBe(false);
  }

  const pageTwo = await owner.query(api.contract_ops.query.listExtensionReceiptsByProject, {
    projectId,
    paginationOpts: { numItems: 2, cursor: results[0].continueCursor },
  });
  expect(pageTwo.page).toEqual([
    {
      preparationId: oldestId,
      trackerId,
      contractId: CONTRACT_ID,
      network: "testnet",
      entryKind: "instance",
      transactionHash: "b".repeat(64),
      status: "failed",
      baseline: {
        liveUntilLedgerSeq: 500,
        observedLedger: 100,
        observedAt: NOW,
        wasmHash: "a".repeat(64),
        remainingLedgers: 400,
      },
      inclusionLedger: 110,
    },
  ]);
  expect(pageTwo.isDone).toBe(true);

  const outsider = asWallet(t, Keypair.random().publicKey());
  await expect(
    outsider.query(api.contract_ops.query.listExtensionReceiptsByProject, {
      projectId,
      paginationOpts,
    }),
  ).rejects.toThrow("Project unavailable");
  await expect(
    t.query(api.contract_ops.query.listExtensionReceiptsByProject, { projectId, paginationOpts }),
  ).rejects.toThrow("Project unavailable");
  await expect(
    owner.query(api.contract_ops.query.listExtensionReceiptsByProject, {
      projectId: otherProjectId,
      paginationOpts,
    }),
  ).rejects.toThrow("Project unavailable");
});

test("receipt history includes claims after tracker and Registry-link removal", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-receipt-after-untracking");
  const tracked = await createTracker(t, projectId, CONTRACT_ID);
  const preparationId = await createExtensionPreparation(
    t,
    projectId,
    tracked.trackerId,
    tracked.projectContractId,
    {
      claimedAt: NOW,
      status: "confirmed",
      includeEvidence: true,
      expiresAt: NOW - 60_000,
    },
  );

  await t.run(async (ctx) => {
    await ctx.db.delete("contractOpsTrackers", tracked.trackerId);
    await ctx.db.delete("projectContracts", tracked.projectContractId);
  });

  const result = await owner.query(api.contract_ops.query.listExtensionReceiptsByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(result.page).toMatchObject([
    {
      preparationId,
      trackerId: tracked.trackerId,
      status: "confirmed",
      transactionHash: "b".repeat(64),
      inclusionLedger: 110,
      verifiedObservation: {
        liveUntilLedgerSeq: 1_500,
        observedLedger: 110,
        remainingLedgers: 1_390,
      },
    },
  ]);
});

test.each([
  "pending",
  "duplicate",
  "confirmed",
  "failed",
  "rejected",
  "unknown",
  "not_sent",
] as const)("receipt projection preserves the %s outcome", async (status) => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, `contractops-receipt-status-${status}`);
  const tracked = await createTracker(t, projectId, CONTRACT_ID);
  const preparationId = await createExtensionPreparation(
    t,
    projectId,
    tracked.trackerId,
    tracked.projectContractId,
    { claimedAt: NOW, status, includeEvidence: status === "confirmed" },
  );

  const result = await owner.query(api.contract_ops.query.listExtensionReceiptsByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(result.page[0]).toMatchObject({ preparationId, status });
  if (status !== "confirmed" && status !== "failed") {
    expect(result.page[0]).not.toHaveProperty("inclusionLedger");
  }
  if (status !== "confirmed") {
    expect(result.page[0]).not.toHaveProperty("verifiedObservation");
  }
});

test("extension receipt pages reject invalid page sizes", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-receipt-invalid-page");

  for (const numItems of [0, 1.5, 101]) {
    await expect(
      owner.query(api.contract_ops.query.listExtensionReceiptsByProject, {
        projectId,
        paginationOpts: { numItems, cursor: null },
      }),
    ).rejects.toThrow("Page size must be between 1 and 100");
  }
});

test("receipt history returns an empty page and denies retired projects", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const projectId = await createProject(t, "contractops-empty-receipt-history");
  const retiredProjectId = await createProject(t, "contractops-retired-receipt-history");
  await t.run(async (ctx) => {
    await ctx.db.patch(retiredProjectId, { retiredAt: NOW });
  });

  const paginationOpts = { numItems: 10, cursor: null };
  const result = await owner.query(api.contract_ops.query.listExtensionReceiptsByProject, {
    projectId,
    paginationOpts,
  });
  expect(result.page).toEqual([]);
  expect(result.isDone).toBe(true);
  await expect(
    owner.query(api.contract_ops.query.listExtensionReceiptsByProject, {
      projectId: retiredProjectId,
      paginationOpts,
    }),
  ).rejects.toThrow("Project unavailable");
});
