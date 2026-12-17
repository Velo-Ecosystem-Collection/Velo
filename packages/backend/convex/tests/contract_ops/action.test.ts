/// <reference types="vite/client" />

import { Keypair } from "@repo/stellar";
import { readTestnetContractOpsTtl } from "@repo/stellar/contract-ops-rpc";
import { convexTest } from "convex-test";
import { beforeEach, expect, test, vi } from "vitest";

import type { Id } from "../../_generated/dataModel";
import type { TestnetContractOpsTtlResult } from "@repo/stellar/contract-ops-rpc";

import { api, internal } from "../../_generated/api";
import schema from "../../schema";

vi.mock("@repo/stellar/contract-ops-rpc", () => ({
  readTestnetContractOpsTtl: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

const modules = import.meta.glob("../../**/*.ts");
const OWNER = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";
const CONTRACT_ID = "CC7RENKPGXGF6MMEMGJ4YWUBOBGQYOCGG33PNSONQF56UMMAQ22TWH6R";
const OBSERVATION = {
  liveUntilLedgerSeq: 240,
  observedLedger: 200,
  remainingLedgers: 40,
  observedAt: 1_797_494_400_000,
  wasmHash: "a".repeat(64),
};

function asWallet(t: ReturnType<typeof convexTest>, address: string) {
  return t.withIdentity({
    subject: address,
    issuer: "http://localhost:3000",
    tokenIdentifier: `http://localhost:3000|${address}`,
  });
}

async function createTarget(t: ReturnType<typeof convexTest>, status = "active" as const) {
  const projectId = await t.run(
    async (ctx) =>
      await ctx.db.insert("projects", {
        name: "ContractOps action",
        slug: `contractops-action-${crypto.randomUUID()}`,
        description: "ContractOps action test",
        metadataJson: "{}",
        metadataHash: "0".repeat(64),
        ownerAddress: OWNER,
        status: "draft",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
  );
  const projectContractId = await t.run(
    async (ctx) =>
      await ctx.db.insert("projectContracts", {
        projectId,
        ownerAddress: OWNER,
        registryProjectId: 1,
        contractId: CONTRACT_ID,
        status,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
  );
  return { projectId, projectContractId };
}

function setReading(result: TestnetContractOpsTtlResult) {
  vi.mocked(readTestnetContractOpsTtl).mockResolvedValue(result);
}

test("tracking seeds paired observations and repeat tracking avoids another RPC", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  const owner = asWallet(t, OWNER);
  const started = await owner.action(api.contract_ops.action.startTracking, target);
  expect(started.status).toBe("tracked");
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  const repeated = await owner.action(api.contract_ops.action.startTracking, target);

  expect(repeated).toEqual({ status: "already_tracked", trackerId: started.trackerId });
  expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1);
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.lastGoodInstance?.observedLedger).toBe(200);
  expect(tracker?.lastGoodCode?.wasmHash).toBe("a".repeat(64));
});

test("confirmed WASM without a valid TTL can be tracked, while unsupported instances cannot", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  setReading({ ok: true, outcome: "unavailable", verifiedWasmInstance: true });

  const result = await asWallet(t, OWNER).action(api.contract_ops.action.startTracking, target);
  expect(result.status).toBe("tracked");
  if (result.status === "tracked") {
    const tracker = await t.run((ctx) =>
      ctx.db.get("contractOpsTrackers", result.trackerId as Id<"contractOpsTrackers">),
    );
    expect(tracker?.latestAttempt?.outcome).toBe("unavailable");
    expect(tracker?.lastGoodInstance).toBeUndefined();
  }

  const other = await createTarget(t);
  setReading({ ok: true, outcome: "unsupported" });
  expect(await asWallet(t, OWNER).action(api.contract_ops.action.startTracking, other)).toEqual({
    status: "unsupported",
  });
});

test("denied tracking makes no RPC call and refresh failure retains verified readings", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const viewer = Keypair.random().publicKey();
  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId: target.projectId,
      walletAddress: viewer,
      role: "viewer",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  expect(await asWallet(t, viewer).action(api.contract_ops.action.startTracking, target)).toEqual({
    status: "unauthorized",
  });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();

  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(trackerId, {
      lastGoodInstance: {
        liveUntilLedgerSeq: OBSERVATION.liveUntilLedgerSeq,
        observedLedger: OBSERVATION.observedLedger,
        observedAt: OBSERVATION.observedAt,
        wasmHash: OBSERVATION.wasmHash,
      },
      lastGoodCode: {
        liveUntilLedgerSeq: OBSERVATION.liveUntilLedgerSeq,
        observedLedger: OBSERVATION.observedLedger,
        observedAt: OBSERVATION.observedAt,
        wasmHash: OBSERVATION.wasmHash,
      },
    });
  });
  setReading({ ok: false, reason: "timeout" });
  expect(
    await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
      projectId: target.projectId,
      trackerId,
    }),
  ).toEqual({ status: "refreshed", trackerId });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.latestAttempt?.outcome).toBe("unavailable");
  expect(tracker?.lastGoodInstance?.observedLedger).toBe(200);
  expect(tracker?.lastGoodCode?.observedLedger).toBe(200);
});

test("cooldown is shared across operators and a late refresh cannot restore an untracked row", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const editor = Keypair.random().publicKey();
  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId: target.projectId,
      walletAddress: editor,
      role: "editor",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );

  let releaseReading: ((result: TestnetContractOpsTtlResult) => void) | undefined;
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(
    new Promise((resolve) => {
      releaseReading = resolve;
    }),
  );
  const owner = asWallet(t, OWNER);
  const pending = owner.action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId,
  });
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1));

  expect(
    await asWallet(t, editor).action(api.contract_ops.action.refresh, {
      projectId: target.projectId,
      trackerId,
    }),
  ).toMatchObject({ status: "cooldown" });
  await owner.mutation(api.contract_ops.mutation.stopTracking, {
    projectId: target.projectId,
    trackerId,
  });
  releaseReading?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  expect(await pending).toEqual({ status: "stale" });
  expect(await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId))).toBeNull();
});

test("a late refresh is discarded after editor access is revoked", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const editorAddress = Keypair.random().publicKey();
  const membershipId = await t.run(
    async (ctx) =>
      await ctx.db.insert("projectMemberships", {
        projectId: target.projectId,
        walletAddress: editorAddress,
        role: "editor",
        addedBy: OWNER,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
  );
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  let releaseReading: ((result: TestnetContractOpsTtlResult) => void) | undefined;
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(
    new Promise((resolve) => {
      releaseReading = resolve;
    }),
  );

  const pending = asWallet(t, editorAddress).action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId,
  });
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1));
  await t.run((ctx) => ctx.db.delete(membershipId));
  releaseReading?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  expect(await pending).toEqual({ status: "stale" });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.latestAttempt).toBeUndefined();
  expect(tracker?.lastGoodInstance).toBeUndefined();
});
