/// <reference types="vite/client" />

import { Keypair } from "@repo/stellar";
import {
  deriveContractCodeKey,
  deriveContractInstanceKey,
} from "@repo/stellar/contract-ops-ledger-keys";
import { readTestnetContractOpsTtl } from "@repo/stellar/contract-ops-rpc";
import { Networks, SorobanDataBuilder, Transaction, xdr } from "@stellar/stellar-sdk";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Id } from "../../_generated/dataModel";
import type { TestnetContractOpsTtlResult } from "@repo/stellar/contract-ops-rpc";

import { api, internal } from "../../_generated/api";
import schema from "../../schema";

vi.mock("@repo/stellar/contract-ops-rpc", async () => {
  const actual = await vi.importActual<typeof import("@repo/stellar/contract-ops-rpc")>(
    "@repo/stellar/contract-ops-rpc",
  );
  return { ...actual, readTestnetContractOpsTtl: vi.fn() };
});

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const modules = import.meta.glob("../../**/*.ts");
const OWNER = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";
const CONTRACT_ID = "CC7RENKPGXGF6MMEMGJ4YWUBOBGQYOCGG33PNSONQF56UMMAQ22TWH6R";
const OTHER_CONTRACT_ID = "CDLZFC3SYJYGW4N2X5Z4LRDNGPFRBRHP5CAUY6TXQLN2PQXXMM7GRR4A";
const OBSERVATION = {
  liveUntilLedgerSeq: 240,
  observedLedger: 200,
  remainingLedgers: 40,
  observedAt: 1_797_494_400_000,
  wasmHash: "a".repeat(64),
};
const STORED_OBSERVATION = {
  liveUntilLedgerSeq: OBSERVATION.liveUntilLedgerSeq,
  observedLedger: OBSERVATION.observedLedger,
  observedAt: OBSERVATION.observedAt,
  wasmHash: OBSERVATION.wasmHash,
};

function rpcResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function rpcEnvelope(result: unknown) {
  return rpcResponse({ jsonrpc: "2.0", id: 1, result });
}

function accountLedgerRow(sourceAddress: string, sequence = "9007199254740993") {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(sourceAddress).xdrAccountId(),
    }),
  );
  const entry = new xdr.AccountEntry({
    accountId: key.account().accountId(),
    balance: xdr.Int64.fromString("10000000"),
    seqNum: xdr.Int64.fromString(sequence),
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: Buffer.alloc(4),
    signers: [],
    ext: new xdr.AccountEntryExt(0),
  });
  return { key: key.toXDR("base64"), xdr: xdr.LedgerEntryData.account(entry).toXDR("base64") };
}

function archivalLedgerRow() {
  const key = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId: xdr.ConfigSettingId.configSettingStateArchival(),
    }),
  );
  const settings = new xdr.StateArchivalSettings({
    maxEntryTtl: 10_000,
    minTemporaryTtl: 100,
    minPersistentTtl: 100,
    persistentRentRateDenominator: xdr.Int64.fromString("1"),
    tempRentRateDenominator: xdr.Int64.fromString("1"),
    maxEntriesToArchive: 100,
    liveSorobanStateSizeWindowSampleSize: 1,
    liveSorobanStateSizeWindowSamplePeriod: 1,
    evictionScanSize: 1,
    startingEvictionScanLevel: 0,
  });
  const data = xdr.LedgerEntryData.configSetting(
    xdr.ConfigSettingEntry.configSettingStateArchival(settings),
  );
  return { key: key.toXDR("base64"), xdr: data.toXDR("base64") };
}

function installExtensionSimulationRpc(
  sourceAddress = OWNER,
  options: {
    holdSimulation?: boolean;
    holdSecondAccountRead?: boolean;
    holdSend?: boolean;
    failSimulation?: boolean;
    sendMode?: "pending" | "timeout";
    sendStatus?: "PENDING" | "DUPLICATE";
    receiptStatus?: "SUCCESS" | "FAILED" | "NOT_FOUND";
    receiptEnvelopeXdr?: string;
    receiptMutation?:
      | "wrong_hash"
      | "low_ledger"
      | "out_of_range"
      | "bad_envelope"
      | "bad_result"
      | "outcome_mismatch"
      | "fee_bump";
    inclusionLedger?: number;
    accountSequence?: string;
    sequenceAfterFirstLedgerRead?: string;
    ledgerLatest?: number;
  } = {},
) {
  let markSimulationStarted!: () => void;
  let releaseSimulation!: () => void;
  let markSecondAccountReadStarted!: () => void;
  let releaseSecondAccountRead!: () => void;
  let markSendStarted!: () => void;
  let releaseSend!: () => void;
  const simulationStarted = new Promise<void>((resolve) => {
    markSimulationStarted = resolve;
  });
  const simulationReleased = new Promise<void>((resolve) => {
    releaseSimulation = resolve;
  });
  const secondAccountReadStarted = new Promise<void>((resolve) => {
    markSecondAccountReadStarted = resolve;
  });
  const secondAccountReadReleased = new Promise<void>((resolve) => {
    releaseSecondAccountRead = resolve;
  });
  const sendStarted = new Promise<void>((resolve) => {
    markSendStarted = resolve;
  });
  const sendReleased = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });
  let sendCount = 0;
  let lookupCount = 0;
  const submittedHashes: string[] = [];
  const lookupHashes: string[] = [];
  let submittedEnvelopeXdr: string | undefined = options.receiptEnvelopeXdr;
  let ledgerEntryReadCount = 0;
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as {
      method: string;
      params?: { transaction?: string; hash?: string };
    };
    if (request.method === "getNetwork") {
      return rpcEnvelope({ passphrase: Networks.TESTNET });
    }
    if (request.method === "getLedgerEntries") {
      ledgerEntryReadCount += 1;
      const sequence =
        ledgerEntryReadCount > 1
          ? (options.sequenceAfterFirstLedgerRead ?? options.accountSequence)
          : options.accountSequence;
      if (ledgerEntryReadCount > 1 && options.holdSecondAccountRead) {
        markSecondAccountReadStarted();
        await secondAccountReadReleased;
      }
      return rpcEnvelope({
        latestLedger: options.ledgerLatest ?? 205,
        entries: [accountLedgerRow(sourceAddress, sequence), archivalLedgerRow()],
      });
    }
    if (request.method === "simulateTransaction" && request.params?.transaction) {
      markSimulationStarted();
      if (options.holdSimulation) await simulationReleased;
      if (options.failSimulation) {
        return rpcEnvelope({ error: "simulation rejected" });
      }
      const envelope = xdr.TransactionEnvelope.fromXDR(request.params.transaction, "base64");
      if (envelope.switch().name !== "envelopeTypeTx") throw new Error("Unexpected envelope");
      const data = envelope.v1().tx().ext().sorobanData();
      const footprint = data.resources().footprint();
      const simulatedData = new SorobanDataBuilder()
        .setFootprint(footprint.readOnly(), footprint.readWrite())
        .setResourceFee(12_345)
        .build();
      return rpcEnvelope({
        latestLedger: 206,
        transactionData: simulatedData.toXDR("base64"),
        minResourceFee: "12345",
      });
    }
    if (request.method === "sendTransaction" && request.params?.transaction) {
      sendCount += 1;
      submittedEnvelopeXdr = request.params.transaction;
      const transaction = new Transaction(request.params.transaction, Networks.TESTNET);
      submittedHashes.push(transaction.hash().toString("hex"));
      if (options.holdSend) {
        markSendStarted();
        await sendReleased;
      }
      if (options.sendMode === "timeout") throw new Error("Connection closed after send");
      return rpcEnvelope({
        status: options.sendStatus ?? "PENDING",
        hash: transaction.hash().toString("hex"),
        latestLedger: options.ledgerLatest ?? 210,
      });
    }
    if (request.method === "getTransaction" && request.params?.hash) {
      lookupCount += 1;
      lookupHashes.push(request.params.hash);
      const status = options.receiptStatus ?? "NOT_FOUND";
      if (status === "NOT_FOUND") {
        return rpcEnvelope({
          status,
          txHash: request.params.hash,
          oldestLedger: 1,
          latestLedger: options.ledgerLatest ?? 210,
          ledger: 0,
        });
      }
      const result = new xdr.TransactionResult({
        feeCharged: xdr.Int64.fromString("100"),
        result:
          (status === "SUCCESS") !== (options.receiptMutation === "outcome_mismatch")
            ? xdr.TransactionResultResult.txSuccess([])
            : xdr.TransactionResultResult.txFailed([]),
        ext: new xdr.TransactionResultExt(0),
      });
      return rpcEnvelope({
        status,
        txHash: options.receiptMutation === "wrong_hash" ? "f".repeat(64) : request.params.hash,
        oldestLedger: 1,
        latestLedger: options.ledgerLatest ?? 210,
        ledger:
          options.receiptMutation === "low_ledger"
            ? 205
            : options.receiptMutation === "out_of_range"
              ? (options.ledgerLatest ?? 210) + 1
              : (options.inclusionLedger ?? 210),
        feeBump: options.receiptMutation === "fee_bump",
        envelopeXdr:
          options.receiptMutation === "bad_envelope" ? "malformed" : submittedEnvelopeXdr,
        resultXdr: options.receiptMutation === "bad_result" ? "malformed" : result.toXDR("base64"),
      });
    }
    throw new Error(`Unexpected RPC method ${request.method}`);
  }) as typeof fetch;
  vi.stubEnv("STELLAR_RPC_URL", "https://contractops-test.example/rpc");
  vi.stubGlobal("fetch", fetcher);
  return {
    simulationStarted,
    releaseSimulation,
    secondAccountReadStarted,
    releaseSecondAccountRead,
    sendStarted,
    releaseSend,
    sendCount: () => sendCount,
    lookupCount: () => lookupCount,
    submittedHashes: () => [...submittedHashes],
    lookupHashes: () => [...lookupHashes],
  };
}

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

async function createTrackedTarget(t: ReturnType<typeof convexTest>) {
  const target = await createTarget(t);
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  return { ...target, trackerId };
}

function setReading(result: TestnetContractOpsTtlResult) {
  vi.mocked(readTestnetContractOpsTtl).mockResolvedValue(result);
}

async function seedExtensionHash(t: ReturnType<typeof convexTest>) {
  const target = await createTrackedTarget(t);
  await t.run((ctx) =>
    ctx.db.patch(target.trackerId, {
      lastGoodInstance: STORED_OBSERVATION,
      lastGoodCode: STORED_OBSERVATION,
      warningEvaluation: {
        policyRevision: 1,
        instance: {
          policyRevision: 1,
          state: "active",
          firstLowAt: OBSERVATION.observedAt,
          lastLowAt: OBSERVATION.observedAt,
        },
      },
    }),
  );
  return target;
}

function extensionArgs(
  target: Awaited<ReturnType<typeof seedExtensionHash>>,
  entryKind: "instance" | "code",
) {
  return {
    projectId: target.projectId,
    trackerId: target.trackerId,
    contractId: CONTRACT_ID,
    sourceAddress: OWNER,
    network: "testnet" as const,
    entryKind,
  };
}

test("extension target authorization accepts owners and editors for either entry without a warning", async () => {
  const t = convexTest(schema, modules);
  const target = await createTrackedTarget(t);
  const trackerBefore = await t.run((ctx) => ctx.db.get("contractOpsTrackers", target.trackerId));
  const editor = Keypair.random().publicKey();
  await t.run((ctx) =>
    ctx.db.insert("projectMemberships", {
      projectId: target.projectId,
      walletAddress: editor,
      role: "editor",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );

  const ownerResult = await asWallet(t, OWNER).query(
    internal.contract_ops.action_internal.authorizeExtensionTarget,
    {
      projectId: target.projectId,
      trackerId: target.trackerId,
      contractId: CONTRACT_ID,
      sourceAddress: OWNER,
      network: "testnet",
      entryKind: "instance",
    },
  );
  const editorResult = await asWallet(t, editor).query(
    internal.contract_ops.action_internal.authorizeExtensionTarget,
    {
      projectId: target.projectId,
      trackerId: target.trackerId,
      contractId: CONTRACT_ID,
      sourceAddress: editor,
      network: "testnet",
      entryKind: "code",
    },
  );

  expect(ownerResult).toEqual({
    status: "authorized",
    projectId: target.projectId,
    trackerId: target.trackerId,
    projectContractId: target.projectContractId,
    projectContractUpdatedAt: expect.any(Number),
    contractId: CONTRACT_ID,
    sourceAddress: OWNER,
    network: "testnet",
    entryKind: "instance",
  });
  expect(editorResult).toMatchObject({
    status: "authorized",
    projectId: target.projectId,
    trackerId: target.trackerId,
    projectContractId: target.projectContractId,
    contractId: CONTRACT_ID,
    sourceAddress: editor,
    network: "testnet",
    entryKind: "code",
  });
  expect(await t.run((ctx) => ctx.db.get("contractOpsTrackers", target.trackerId))).toEqual(
    trackerBefore,
  );
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();
});

test("extension target authorization denies anonymous, service, viewer, revoked, retired, and contract-account access", async () => {
  const t = convexTest(schema, modules);
  const target = await createTrackedTarget(t);
  const viewer = Keypair.random().publicKey();
  const editor = Keypair.random().publicKey();
  const contractAccount = CONTRACT_ID;
  await t.run(async (ctx) => {
    await ctx.db.insert("projectMemberships", {
      projectId: target.projectId,
      walletAddress: viewer,
      role: "viewer",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("projectMemberships", {
      projectId: target.projectId,
      walletAddress: editor,
      role: "editor",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("projectMemberships", {
      projectId: target.projectId,
      walletAddress: contractAccount,
      role: "editor",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });

  const args = {
    projectId: target.projectId,
    trackerId: target.trackerId,
    contractId: CONTRACT_ID,
    sourceAddress: OWNER,
    network: "testnet" as const,
    entryKind: "instance" as const,
  };
  expect(
    await t.query(internal.contract_ops.action_internal.authorizeExtensionTarget, args),
  ).toEqual({ status: "unauthorized" });
  expect(
    await t
      .withIdentity({
        subject: "velo-wallet-auth-service",
        issuer: "http://localhost:3000",
        tokenIdentifier: "http://localhost:3000|velo-wallet-auth-service",
      })
      .query(internal.contract_ops.action_internal.authorizeExtensionTarget, args),
  ).toEqual({ status: "unauthorized" });
  expect(
    await asWallet(t, viewer).query(
      internal.contract_ops.action_internal.authorizeExtensionTarget,
      args,
    ),
  ).toEqual({ status: "unauthorized" });
  expect(
    await asWallet(t, editor).query(
      internal.contract_ops.action_internal.authorizeExtensionTarget,
      { ...args, sourceAddress: editor },
    ),
  ).toMatchObject({ status: "authorized", sourceAddress: editor });
  await t.run(async (ctx) => {
    const membership = await ctx.db
      .query("projectMemberships")
      .withIndex("by_project_and_wallet_address", (q) =>
        q.eq("projectId", target.projectId).eq("walletAddress", editor),
      )
      .unique();
    if (membership) await ctx.db.delete(membership._id);
  });
  expect(
    await asWallet(t, editor).query(
      internal.contract_ops.action_internal.authorizeExtensionTarget,
      { ...args, sourceAddress: editor },
    ),
  ).toEqual({ status: "unauthorized" });
  expect(
    await asWallet(t, contractAccount).query(
      internal.contract_ops.action_internal.authorizeExtensionTarget,
      args,
    ),
  ).toEqual({ status: "unauthorized" });

  await t.run((ctx) => ctx.db.patch(target.projectId, { retiredAt: Date.now() }));
  expect(
    await asWallet(t, OWNER).query(
      internal.contract_ops.action_internal.authorizeExtensionTarget,
      args,
    ),
  ).toEqual({ status: "unauthorized" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();
});

test("extension target authorization rejects foreign, inactive, changed, and malformed targets", async () => {
  const t = convexTest(schema, modules);
  const first = await createTrackedTarget(t);
  const second = await createTrackedTarget(t);
  const query = (projectId: Id<"projects">, trackerId: Id<"contractOpsTrackers">) =>
    asWallet(t, OWNER).query(internal.contract_ops.action_internal.authorizeExtensionTarget, {
      projectId,
      trackerId,
      contractId: CONTRACT_ID,
      sourceAddress: OWNER,
      network: "testnet",
      entryKind: "instance",
    });

  expect(await query(first.projectId, second.trackerId)).toEqual({ status: "unavailable" });
  expect(
    await asWallet(t, OWNER).query(internal.contract_ops.action_internal.authorizeExtensionTarget, {
      projectId: first.projectId,
      trackerId: first.trackerId,
      contractId: "not-a-contract",
      sourceAddress: OWNER,
      network: "testnet",
      entryKind: "instance",
    }),
  ).toEqual({ status: "unavailable" });
  expect(
    await asWallet(t, OWNER).query(internal.contract_ops.action_internal.authorizeExtensionTarget, {
      projectId: first.projectId,
      trackerId: first.trackerId,
      contractId: OTHER_CONTRACT_ID,
      sourceAddress: OWNER,
      network: "testnet",
      entryKind: "instance",
    }),
  ).toEqual({ status: "unavailable" });
  expect(
    await asWallet(t, OWNER).query(internal.contract_ops.action_internal.authorizeExtensionTarget, {
      projectId: first.projectId,
      trackerId: first.trackerId,
      contractId: CONTRACT_ID,
      sourceAddress: "Gbad",
      network: "testnet",
      entryKind: "instance",
    }),
  ).toEqual({ status: "unavailable" });
  expect(
    await asWallet(t, OWNER).query(internal.contract_ops.action_internal.authorizeExtensionTarget, {
      projectId: first.projectId,
      trackerId: first.trackerId,
      contractId: CONTRACT_ID,
      sourceAddress: Keypair.random().publicKey(),
      network: "testnet",
      entryKind: "instance",
    }),
  ).toEqual({ status: "unauthorized" });

  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", first.trackerId));
  const link = await t.run((ctx) => ctx.db.get("projectContracts", first.projectContractId));
  if (!tracker || !link) throw new Error("Expected test tracker and Registry link");
  const revision = link.updatedAt;
  const authorized = await asWallet(t, OWNER).query(
    internal.contract_ops.action_internal.authorizeExtensionTarget,
    {
      projectId: first.projectId,
      trackerId: first.trackerId,
      contractId: CONTRACT_ID,
      sourceAddress: OWNER,
      network: "testnet",
      entryKind: "code",
      expectedProjectContractUpdatedAt: revision,
    },
  );
  expect(authorized.status).toBe("authorized");

  const malformedNetwork = {
    projectId: first.projectId,
    trackerId: first.trackerId,
    contractId: CONTRACT_ID,
    sourceAddress: OWNER,
    network: "mainnet",
    entryKind: "instance",
  };
  await expect(
    asWallet(t, OWNER).query(
      internal.contract_ops.action_internal.authorizeExtensionTarget,
      malformedNetwork as never,
    ),
  ).rejects.toThrow();
  const malformedEntryKind = { ...malformedNetwork, network: "testnet", entryKind: "wasm" };
  await expect(
    asWallet(t, OWNER).query(
      internal.contract_ops.action_internal.authorizeExtensionTarget,
      malformedEntryKind as never,
    ),
  ).rejects.toThrow();

  await t.run((ctx) => ctx.db.patch(first.projectContractId, { updatedAt: Number.NaN }));
  expect(await query(first.projectId, first.trackerId)).toEqual({ status: "unavailable" });

  await t.run((ctx) => ctx.db.patch(first.projectContractId, { updatedAt: revision }));
  await t.run((ctx) => ctx.db.patch(first.projectContractId, { updatedAt: revision + 1 }));
  expect(
    await asWallet(t, OWNER).query(internal.contract_ops.action_internal.authorizeExtensionTarget, {
      projectId: first.projectId,
      trackerId: first.trackerId,
      contractId: CONTRACT_ID,
      sourceAddress: OWNER,
      network: "testnet",
      entryKind: "code",
      expectedProjectContractUpdatedAt: revision,
    }),
  ).toEqual({ status: "unavailable" });

  await t.run((ctx) =>
    ctx.db.patch(first.projectContractId, { updatedAt: revision, contractId: OTHER_CONTRACT_ID }),
  );
  expect(await query(first.projectId, first.trackerId)).toEqual({ status: "unavailable" });

  await t.run((ctx) =>
    ctx.db.patch(first.projectContractId, { contractId: CONTRACT_ID, status: "stale" }),
  );
  expect(await query(first.projectId, first.trackerId)).toEqual({ status: "unavailable" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();
});

test("live extension verification returns the selected fresh baseline and exact ledger key", async () => {
  const t = convexTest(schema, modules);
  const target = await seedExtensionHash(t);
  const trackerBefore = await t.run((ctx) => ctx.db.get("contractOpsTrackers", target.trackerId));
  const observedAt = Date.now();
  const freshInstance = {
    ...OBSERVATION,
    observedLedger: 210,
    liveUntilLedgerSeq: 270,
    remainingLedgers: 60,
    observedAt,
  };
  const freshCode = {
    ...OBSERVATION,
    observedLedger: 210,
    liveUntilLedgerSeq: 280,
    remainingLedgers: 70,
    observedAt,
  };
  setReading({ ok: true, outcome: "success", instance: freshInstance, code: freshCode });

  const instance = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "instance"),
  );
  const code = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "code"),
  );

  expect(instance).toMatchObject({
    status: "verified",
    entryKind: "instance",
    ledgerKeyXdr: deriveContractInstanceKey(CONTRACT_ID).toXDR("base64"),
    baseline: {
      liveUntilLedgerSeq: freshInstance.liveUntilLedgerSeq,
      observedLedger: freshInstance.observedLedger,
      observedAt,
      remainingLedgers: 60,
      wasmHash: OBSERVATION.wasmHash,
    },
  });
  expect(code).toMatchObject({
    status: "verified",
    entryKind: "code",
    ledgerKeyXdr: deriveContractCodeKey(OBSERVATION.wasmHash).toXDR("base64"),
    baseline: {
      liveUntilLedgerSeq: freshCode.liveUntilLedgerSeq,
      observedLedger: freshCode.observedLedger,
      remainingLedgers: 70,
      wasmHash: OBSERVATION.wasmHash,
    },
  });
  expect(readTestnetContractOpsTtl).toHaveBeenCalledWith(CONTRACT_ID, {
    rpcUrl: undefined,
    expectedWasmHash: OBSERVATION.wasmHash,
  });

  const partialInstance = { ...freshInstance, observedLedger: 211, liveUntilLedgerSeq: 271 };
  setReading({ ok: true, outcome: "instance_only", instance: partialInstance });
  const verifiedPartialInstance = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "instance"),
  );
  expect(verifiedPartialInstance).toMatchObject({
    status: "verified",
    entryKind: "instance",
    baseline: { observedLedger: 211, remainingLedgers: 60 },
  });

  const partialCode = { ...freshCode, observedLedger: 212, liveUntilLedgerSeq: 282 };
  setReading({ ok: true, outcome: "code_only", code: partialCode });
  const verifiedPartialCode = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "code"),
  );
  expect(verifiedPartialCode).toMatchObject({
    status: "verified",
    entryKind: "code",
    baseline: { observedLedger: 212, remainingLedgers: 70 },
  });

  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", target.trackerId));
  expect(tracker).toEqual(trackerBefore);
});

async function verifiedPreparation(
  t: ReturnType<typeof convexTest>,
  tracked: Awaited<ReturnType<typeof seedExtensionHash>>,
  entryKind: "instance" | "code" = "instance",
  sourceAddress = OWNER,
) {
  const observation = { ...OBSERVATION, observedAt: Date.now() };
  setReading({ ok: true, outcome: "success", instance: observation, code: observation });
  const member = asWallet(t, sourceAddress);
  const target = await member.action(internal.contract_ops.action.verifyLiveExtensionTarget, {
    ...extensionArgs(tracked, entryKind),
    sourceAddress,
  });
  if (target.status !== "verified") throw new Error("Expected verified extension target");
  return {
    target,
    preparedHash: "b".repeat(64),
    expiresAt: Date.now() + 60_000,
    intent: {
      extendTo: 1_000,
      simulationLedger: 201,
      inclusionFeeStroops: 100,
      resourceFeeStroops: "12345",
      totalFeeStroops: 12_445,
    },
  };
}

const { storeExtensionPreparation, claimExtensionPreparation, recordExtensionSubmission } =
  internal.contract_ops.action_internal;

async function preparedSignedExtension(
  t: ReturnType<typeof convexTest>,
  submissionRpcOptions: Parameters<typeof installExtensionSimulationRpc>[1] = {},
  entryKind: "instance" | "code" = "instance",
) {
  const tracked = await seedExtensionHash(t);
  const wallet = Keypair.random();
  const sourceAddress = wallet.publicKey();
  await t.run((ctx) =>
    ctx.db.insert("projectMemberships", {
      projectId: tracked.projectId,
      walletAddress: sourceAddress,
      role: "editor",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const initialObservation = { ...OBSERVATION, observedAt: Date.now() };
  setReading({
    ok: true,
    outcome: "success",
    instance: initialObservation,
    code: initialObservation,
  });
  installExtensionSimulationRpc(sourceAddress);
  const preparation = await asWallet(t, sourceAddress).action(
    api.contract_ops.action.prepareExtension,
    {
      ...extensionArgs(tracked, "instance"),
      entryKind,
      sourceAddress,
      extendTo: 1_000,
    },
  );
  if (preparation.status !== "prepared") throw new Error("Expected prepared extension");
  const signed = new Transaction(preparation.unsignedXdr, Networks.TESTNET);
  signed.sign(wallet);
  const freshObservation = {
    ...initialObservation,
    observedLedger: 207,
    remainingLedgers: initialObservation.liveUntilLedgerSeq - 207,
  };
  setReading({ ok: true, outcome: "success", instance: freshObservation, code: freshObservation });
  const rpc = installExtensionSimulationRpc(sourceAddress, {
    ledgerLatest: 210,
    ...submissionRpcOptions,
  });
  return { tracked, wallet, sourceAddress, preparation, signedXdr: signed.toXDR(), rpc };
}

test("submits a signed extension once, returns its saved outcome on replay, and fences concurrent calls", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  };
  const member = asWallet(t, submission.sourceAddress);
  const results = await Promise.all([
    member.action(api.contract_ops.action.submitExtension, args),
    member.action(api.contract_ops.action.submitExtension, args),
  ]);

  expect(
    results.every((result) => result.status === "pending" || result.status === "unknown"),
  ).toBe(true);
  expect(submission.rpc.sendCount()).toBe(1);
  const replay = await member.action(api.contract_ops.action.submitExtension, args);
  expect(replay).toEqual({
    status: "pending",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(submission.rpc.sendCount()).toBe(1);
  expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
    claimedAt: expect.any(Number),
    preparedHash: submission.preparation.preparedHash,
    submissionStatus: "pending",
    submissionUpdatedAt: expect.any(Number),
  });
});

test("denies a wrong signer and the wrong project member before sending", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  };

  expect(await asWallet(t, OWNER).action(api.contract_ops.action.submitExtension, args)).toEqual({
    status: "unavailable",
  });

  const wrongSigner = Keypair.random();
  const wrongSigned = new Transaction(submission.preparation.unsignedXdr, Networks.TESTNET);
  wrongSigned.sign(wrongSigner);
  expect(
    await asWallet(t, submission.sourceAddress).action(api.contract_ops.action.submitExtension, {
      ...args,
      signedXdr: wrongSigned.toXDR(),
    }),
  ).toEqual({ status: "invalid_envelope" });
  expect(submission.rpc.sendCount()).toBe(0);
  expect(submission.rpc.lookupCount()).toBe(0);
  expect(
    (await t.run((ctx) => ctx.db.get(submission.preparation.preparationId)))?.claimedAt,
  ).toBeUndefined();
});

test("rejects an expired preparation before claiming or sending", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  vi.setSystemTime(submission.preparation.expiresAt);

  expect(
    await asWallet(t, submission.sourceAddress).action(api.contract_ops.action.submitExtension, {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    }),
  ).toEqual({ status: "expired" });
  expect(submission.rpc.sendCount()).toBe(0);
  expect(submission.rpc.lookupCount()).toBe(0);
  expect(
    (await t.run((ctx) => ctx.db.get(submission.preparation.preparationId)))?.claimedAt,
  ).toBeUndefined();
});

test("denies revoked access before claim and on retries without sending", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  await t.run(async (ctx) => {
    const membership = await ctx.db
      .query("projectMemberships")
      .withIndex("by_project_and_wallet_address", (q) =>
        q
          .eq("projectId", submission.tracked.projectId)
          .eq("walletAddress", submission.sourceAddress),
      )
      .unique();
    if (!membership) throw new Error("Expected test membership");
    await ctx.db.delete(membership._id);
  });
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  };

  expect(
    await asWallet(t, submission.sourceAddress).action(
      api.contract_ops.action.submitExtension,
      args,
    ),
  ).toEqual({ status: "unavailable" });
  expect(
    await asWallet(t, submission.sourceAddress).action(
      api.contract_ops.action.submitExtension,
      args,
    ),
  ).toEqual({ status: "unavailable" });
  expect(submission.rpc.sendCount()).toBe(0);
  expect(submission.rpc.lookupCount()).toBe(0);
  expect(
    (await t.run((ctx) => ctx.db.get(submission.preparation.preparationId)))?.claimedAt,
  ).toBeUndefined();
});

test("rejects a Registry link change before claim", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  await t.run(async (ctx) => {
    const link = await ctx.db.get(submission.tracked.projectContractId);
    if (!link) throw new Error("Expected project contract link");
    await ctx.db.patch(link._id, { updatedAt: link.updatedAt + 1 });
  });

  expect(
    await asWallet(t, submission.sourceAddress).action(api.contract_ops.action.submitExtension, {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    }),
  ).toEqual({ status: "unavailable" });
  expect(submission.rpc.sendCount()).toBe(0);
  expect(submission.rpc.lookupCount()).toBe(0);
});

test("rechecks the Registry revision after the final account read before sending", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  const rpc = installExtensionSimulationRpc(submission.sourceAddress, {
    holdSecondAccountRead: true,
    ledgerLatest: 210,
  });
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  };
  const request = asWallet(t, submission.sourceAddress).action(
    api.contract_ops.action.submitExtension,
    args,
  );
  await rpc.secondAccountReadStarted;
  await t.run(async (ctx) => {
    const link = await ctx.db.get(submission.tracked.projectContractId);
    if (!link) throw new Error("Expected project contract link");
    await ctx.db.patch(link._id, { updatedAt: link.updatedAt + 1 });
  });
  rpc.releaseSecondAccountRead();

  expect(await request).toEqual({
    status: "not_sent",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(rpc.sendCount()).toBe(0);
  expect(rpc.lookupCount()).toBe(0);
  expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
    claimedAt: expect.any(Number),
    preparedHash: submission.preparation.preparedHash,
    submissionStatus: "not_sent",
  });
  expect(
    await asWallet(t, submission.sourceAddress).action(
      api.contract_ops.action.submitExtension,
      args,
    ),
  ).toEqual({ status: "not_sent", transactionHash: submission.preparation.preparedHash });
  expect(rpc.sendCount()).toBe(0);
});

test("competing submissions share the original hash and make one send", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  const rpc = installExtensionSimulationRpc(submission.sourceAddress, {
    holdSend: true,
    ledgerLatest: 210,
  });
  const member = asWallet(t, submission.sourceAddress);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  };
  const first = member.action(api.contract_ops.action.submitExtension, args);
  await rpc.sendStarted;
  const second = await member.action(api.contract_ops.action.submitExtension, args);
  rpc.releaseSend();
  const firstResult = await first;

  expect(firstResult).toMatchObject({
    status: "pending",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(second).toEqual({
    status: "unknown",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(rpc.sendCount()).toBe(1);
  expect(rpc.submittedHashes()).toEqual([submission.preparation.preparedHash]);
  expect(rpc.lookupHashes()).toEqual([submission.preparation.preparedHash]);
});

test.each([
  ["SUCCESS", "confirmed"],
  ["FAILED", "failed"],
] as const)(
  "records a validated %s receipt after submission",
  async (receiptStatus, expectedStatus) => {
    const t = convexTest(schema, modules);
    const submission = await preparedSignedExtension(t, {
      receiptStatus,
      inclusionLedger: 210,
    });
    const member = asWallet(t, submission.sourceAddress);
    const args = {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    };

    expect(await member.action(api.contract_ops.action.submitExtension, args)).toEqual({
      status: expectedStatus,
      transactionHash: submission.preparation.preparedHash,
      inclusionLedger: 210,
    });
    expect(submission.rpc.sendCount()).toBe(1);
    expect(submission.rpc.lookupCount()).toBe(1);
    expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
      submissionStatus: expectedStatus,
      inclusionLedger: 210,
    });

    expect(
      await member.action(api.contract_ops.action.reconcileExtension, {
        projectId: args.projectId,
        preparationId: args.preparationId,
      }),
    ).toEqual({
      status: expectedStatus,
      transactionHash: submission.preparation.preparedHash,
      inclusionLedger: 210,
    });
    expect(submission.rpc.lookupCount()).toBe(1);
  },
);

test.each(["instance", "code"] as const)(
  "saves a confirmed %s TTL increase from a post-inclusion read",
  async (entryKind) => {
    const t = convexTest(schema, modules);
    const submission = await preparedSignedExtension(
      t,
      { receiptStatus: "SUCCESS", inclusionLedger: 210 },
      entryKind,
    );
    const before = {
      ...OBSERVATION,
      observedLedger: 207,
      remainingLedgers: OBSERVATION.liveUntilLedgerSeq - 207,
      observedAt: Date.now(),
    };
    const after = {
      ...OBSERVATION,
      liveUntilLedgerSeq: 1_250,
      observedLedger: 210,
      remainingLedgers: 1_040,
      observedAt: Date.now(),
    };
    const resultFor = (selected: typeof before) => ({
      ok: true as const,
      outcome: "success" as const,
      instance: entryKind === "instance" ? selected : before,
      code: entryKind === "code" ? selected : before,
    });
    vi.mocked(readTestnetContractOpsTtl)
      .mockResolvedValueOnce(resultFor(before))
      .mockResolvedValueOnce(resultFor(before))
      .mockResolvedValueOnce(resultFor(after));

    const member = asWallet(t, submission.sourceAddress);
    const args = {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    };
    const result = await member.action(api.contract_ops.action.submitExtension, args);
    expect(result).toEqual({
      status: "confirmed",
      transactionHash: submission.preparation.preparedHash,
      inclusionLedger: 210,
      verifiedObservation: after,
    });
    expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
      verifiedObservation: after,
    });
    const tracker = await t.run((ctx) => ctx.db.get(submission.tracked.trackerId));
    expect(
      entryKind === "instance" ? tracker?.lastGoodInstance : tracker?.lastGoodCode,
    ).toMatchObject({
      liveUntilLedgerSeq: after.liveUntilLedgerSeq,
      observedLedger: after.observedLedger,
      observedAt: after.observedAt,
      wasmHash: after.wasmHash,
    });

    const reads = vi.mocked(readTestnetContractOpsTtl).mock.calls.length;
    expect(
      await member.action(api.contract_ops.action.reconcileExtension, {
        projectId: args.projectId,
        preparationId: args.preparationId,
      }),
    ).toEqual(result);
    expect(vi.mocked(readTestnetContractOpsTtl).mock.calls).toHaveLength(reads);
    expect(submission.rpc.sendCount()).toBe(1);
    expect(submission.rpc.lookupCount()).toBe(1);
  },
);

test("keeps confirmation pending for a pre-inclusion TTL read and retries without another receipt lookup", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, {
    receiptStatus: "SUCCESS",
    inclusionLedger: 210,
  });
  const before = {
    ...OBSERVATION,
    observedLedger: 207,
    remainingLedgers: OBSERVATION.liveUntilLedgerSeq - 207,
    observedAt: Date.now(),
  };
  const tooEarly = {
    ...OBSERVATION,
    liveUntilLedgerSeq: 1_250,
    observedLedger: 209,
    remainingLedgers: 1_041,
    observedAt: Date.now(),
  };
  const after = { ...tooEarly, observedLedger: 210, remainingLedgers: 1_040 };
  const resultFor = (instance: typeof before) => ({
    ok: true as const,
    outcome: "success" as const,
    instance,
    code: before,
  });
  vi.mocked(readTestnetContractOpsTtl)
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce(resultFor(tooEarly));

  const member = asWallet(t, submission.sourceAddress);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
  };
  expect(
    await member.action(api.contract_ops.action.submitExtension, {
      ...args,
      signedXdr: submission.signedXdr,
    }),
  ).toEqual({
    status: "confirmed",
    transactionHash: submission.preparation.preparedHash,
    inclusionLedger: 210,
  });
  const confirmedPreparation = await t.run((ctx) =>
    ctx.db.get(submission.preparation.preparationId),
  );
  expect(confirmedPreparation?.submissionStatus).toBe("confirmed");
  expect(confirmedPreparation?.verifiedObservation).toBeUndefined();

  vi.mocked(readTestnetContractOpsTtl).mockResolvedValueOnce(resultFor(after));
  expect(await member.action(api.contract_ops.action.reconcileExtension, args)).toEqual({
    status: "confirmed",
    transactionHash: submission.preparation.preparedHash,
    inclusionLedger: 210,
    verifiedObservation: after,
  });
  expect(submission.rpc.sendCount()).toBe(1);
  expect(submission.rpc.lookupCount()).toBe(1);
});

test("preserves confirmation during a TTL RPC outage and verifies on reconciliation", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, {
    receiptStatus: "SUCCESS",
    inclusionLedger: 210,
  });
  const before = {
    ...OBSERVATION,
    observedLedger: 207,
    remainingLedgers: OBSERVATION.liveUntilLedgerSeq - 207,
    observedAt: Date.now(),
  };
  const after = {
    ...OBSERVATION,
    liveUntilLedgerSeq: 1_250,
    observedLedger: 210,
    remainingLedgers: 1_040,
    observedAt: Date.now(),
  };
  const resultFor = (instance: typeof before) => ({
    ok: true as const,
    outcome: "success" as const,
    instance,
    code: before,
  });
  vi.mocked(readTestnetContractOpsTtl)
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce({ ok: false, reason: "rpc_unavailable" });

  const member = asWallet(t, submission.sourceAddress);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
  };
  expect(
    await member.action(api.contract_ops.action.submitExtension, {
      ...args,
      signedXdr: submission.signedXdr,
    }),
  ).toEqual({
    status: "confirmed",
    transactionHash: submission.preparation.preparedHash,
    inclusionLedger: 210,
  });

  vi.mocked(readTestnetContractOpsTtl).mockResolvedValueOnce(resultFor(after));
  expect(await member.action(api.contract_ops.action.reconcileExtension, args)).toEqual({
    status: "confirmed",
    transactionHash: submission.preparation.preparedHash,
    inclusionLedger: 210,
    verifiedObservation: after,
  });
  expect(submission.rpc.sendCount()).toBe(1);
  expect(submission.rpc.lookupCount()).toBe(1);
});

test("stores receipt evidence without overwriting an active checker lease", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, {
    receiptStatus: "SUCCESS",
    inclusionLedger: 210,
  });
  const lease = {
    token: "active-checker-lease",
    source: "scheduled" as const,
    claimedAt: Date.now(),
    expiresAt: Date.now() + 20_000,
    projectContractUpdatedAt: 1,
  };
  await t.run((ctx) => ctx.db.patch(submission.tracked.trackerId, { refreshLease: lease }));

  const before = {
    ...OBSERVATION,
    observedLedger: 207,
    remainingLedgers: OBSERVATION.liveUntilLedgerSeq - 207,
    observedAt: Date.now(),
  };
  const after = {
    ...OBSERVATION,
    liveUntilLedgerSeq: 1_250,
    observedLedger: 210,
    remainingLedgers: 1_040,
    observedAt: Date.now(),
  };
  const resultFor = (instance: typeof before) => ({
    ok: true as const,
    outcome: "success" as const,
    instance,
    code: before,
  });
  vi.mocked(readTestnetContractOpsTtl)
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce(resultFor(after));

  const result = await asWallet(t, submission.sourceAddress).action(
    api.contract_ops.action.submitExtension,
    {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    },
  );
  expect(result).toMatchObject({ status: "confirmed", verifiedObservation: after });
  const tracker = await t.run((ctx) => ctx.db.get(submission.tracked.trackerId));
  expect(tracker?.lastGoodInstance?.observedLedger).toBe(OBSERVATION.observedLedger);
  expect(tracker?.refreshLease).toEqual(lease);

  await t.run((ctx) => ctx.db.patch(submission.tracked.trackerId, { refreshLease: undefined }));
  const readerCalls = vi.mocked(readTestnetContractOpsTtl).mock.calls.length;
  expect(
    await asWallet(t, submission.sourceAddress).action(api.contract_ops.action.reconcileExtension, {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
    }),
  ).toMatchObject({ status: "confirmed", verifiedObservation: after });
  expect(vi.mocked(readTestnetContractOpsTtl).mock.calls).toHaveLength(readerCalls);
  const recoveredTracker = await t.run((ctx) => ctx.db.get(submission.tracked.trackerId));
  expect(recoveredTracker?.lastGoodInstance?.observedLedger).toBe(after.observedLedger);
});

test("reevaluates the selected warning while preserving a still-low result", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, {
    receiptStatus: "SUCCESS",
    inclusionLedger: 210,
  });
  await asWallet(t, OWNER).mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: submission.tracked.projectId,
    thresholdLedgers: 2_000,
  });
  const before = {
    ...OBSERVATION,
    observedLedger: 207,
    remainingLedgers: OBSERVATION.liveUntilLedgerSeq - 207,
    observedAt: Date.now(),
  };
  const after = {
    ...OBSERVATION,
    liveUntilLedgerSeq: 1_250,
    observedLedger: 210,
    remainingLedgers: 1_040,
    observedAt: Date.now(),
  };
  const resultFor = (instance: typeof before) => ({
    ok: true as const,
    outcome: "success" as const,
    instance,
    code: before,
  });
  vi.mocked(readTestnetContractOpsTtl)
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce(resultFor(before))
    .mockResolvedValueOnce(resultFor(after));

  await asWallet(t, submission.sourceAddress).action(api.contract_ops.action.submitExtension, {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  });
  const tracker = await t.run((ctx) => ctx.db.get(submission.tracked.trackerId));
  expect(tracker?.warningEvaluation?.instance).toMatchObject({
    policyRevision: 1,
    state: "active",
    lastLowAt: expect.any(Number),
  });
  expect(tracker?.warningEvaluation?.instance?.lastLowAt).toBeGreaterThanOrEqual(after.observedAt);
});

test("verifies a saved confirmation after its tracker and Registry link are removed", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, { sendMode: "timeout" });
  const member = asWallet(t, submission.sourceAddress);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
  };
  expect(
    await member.action(api.contract_ops.action.submitExtension, {
      ...args,
      signedXdr: submission.signedXdr,
    }),
  ).toMatchObject({ status: "unknown" });

  await t.run(async (ctx) => {
    await ctx.db.delete(submission.tracked.trackerId);
    await ctx.db.delete(submission.tracked.projectContractId);
  });
  const postConfirmation = {
    ...OBSERVATION,
    liveUntilLedgerSeq: 1_250,
    observedLedger: 211,
    remainingLedgers: 1_039,
    observedAt: Date.now(),
  };
  setReading({ ok: true, outcome: "instance_only", instance: postConfirmation });
  const receiptRpc = installExtensionSimulationRpc(submission.sourceAddress, {
    receiptStatus: "SUCCESS",
    receiptEnvelopeXdr: submission.signedXdr,
    inclusionLedger: 210,
    ledgerLatest: 212,
  });

  expect(await member.action(api.contract_ops.action.reconcileExtension, args)).toEqual({
    status: "confirmed",
    transactionHash: submission.preparation.preparedHash,
    inclusionLedger: 210,
    verifiedObservation: postConfirmation,
  });
  expect(receiptRpc.sendCount()).toBe(0);
  expect(receiptRpc.lookupCount()).toBe(1);
  expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
    verifiedObservation: postConfirmation,
  });
});

test("checks a duplicate send by hash and preserves duplicate when the receipt is not found", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, { sendStatus: "DUPLICATE" });
  const result = await asWallet(t, submission.sourceAddress).action(
    api.contract_ops.action.submitExtension,
    {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    },
  );
  expect(result).toEqual({
    status: "duplicate",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(submission.rpc.lookupCount()).toBe(1);
});

test("resolves an uncertain send to a saved receipt without retransmission", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, {
    sendMode: "timeout",
    receiptStatus: "SUCCESS",
    inclusionLedger: 210,
  });
  const result = await asWallet(t, submission.sourceAddress).action(
    api.contract_ops.action.submitExtension,
    {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    },
  );
  expect(result).toEqual({
    status: "confirmed",
    transactionHash: submission.preparation.preparedHash,
    inclusionLedger: 210,
  });
  expect(submission.rpc.sendCount()).toBe(1);
  expect(submission.rpc.lookupCount()).toBe(1);
});

test.each([
  "wrong_hash",
  "low_ledger",
  "out_of_range",
  "bad_envelope",
  "bad_result",
  "outcome_mismatch",
  "fee_bump",
] as const)("keeps a %s receipt unresolved", async (receiptMutation) => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, {
    receiptStatus: "SUCCESS",
    receiptMutation,
    inclusionLedger: 210,
  });
  const result = await asWallet(t, submission.sourceAddress).action(
    api.contract_ops.action.submitExtension,
    {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      signedXdr: submission.signedXdr,
    },
  );
  expect(result).toEqual({
    status: "pending",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
    submissionStatus: "pending",
  });
});

test("reconciles by saved hash after the tracker and Registry link are removed", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, { sendMode: "timeout" });
  const member = asWallet(t, submission.sourceAddress);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  };
  expect(await member.action(api.contract_ops.action.submitExtension, args)).toMatchObject({
    status: "unknown",
    transactionHash: submission.preparation.preparedHash,
  });

  await t.run(async (ctx) => {
    await ctx.db.delete(submission.tracked.trackerId);
    await ctx.db.delete(submission.tracked.projectContractId);
  });
  const recoveredRpc = installExtensionSimulationRpc(submission.sourceAddress, {
    receiptStatus: "SUCCESS",
    receiptEnvelopeXdr: submission.signedXdr,
    inclusionLedger: 211,
    ledgerLatest: 212,
  });
  const reconciliations = await Promise.all([
    member.action(api.contract_ops.action.reconcileExtension, {
      projectId: args.projectId,
      preparationId: args.preparationId,
    }),
    member.action(api.contract_ops.action.reconcileExtension, {
      projectId: args.projectId,
      preparationId: args.preparationId,
    }),
  ]);
  expect(reconciliations).toEqual([
    {
      status: "confirmed",
      transactionHash: submission.preparation.preparedHash,
      inclusionLedger: 211,
    },
    {
      status: "confirmed",
      transactionHash: submission.preparation.preparedHash,
      inclusionLedger: 211,
    },
  ]);
  expect(recoveredRpc.sendCount()).toBe(0);
  expect(recoveredRpc.lookupCount()).toBe(2);
});

test("requires the original signing wallet and current project access for reconciliation", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, { sendMode: "timeout" });
  const result = await asWallet(t, OWNER).action(api.contract_ops.action.reconcileExtension, {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
  });
  expect(result).toEqual({ status: "unauthorized" });
  expect(submission.rpc.lookupCount()).toBe(0);
});

test("rechecks project access after a receipt lookup", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, { sendMode: "timeout" });
  const member = asWallet(t, submission.sourceAddress);
  const submitResult = await member.action(api.contract_ops.action.submitExtension, {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  });
  expect(submitResult).toMatchObject({ status: "unknown" });
  await t.run(async (ctx) => {
    const membership = await ctx.db
      .query("projectMemberships")
      .withIndex("by_project_and_wallet_address", (q) =>
        q
          .eq("projectId", submission.tracked.projectId)
          .eq("walletAddress", submission.sourceAddress),
      )
      .unique();
    if (!membership) throw new Error("Expected test membership");
    await ctx.db.delete(membership._id);
  });

  expect(
    await member.action(api.contract_ops.action.reconcileExtension, {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
    }),
  ).toEqual({ status: "unauthorized" });
  await expect(
    member.mutation(recordExtensionSubmission, {
      projectId: submission.tracked.projectId,
      preparationId: submission.preparation.preparationId,
      preparedHash: submission.preparation.preparedHash,
      status: "confirmed",
      inclusionLedger: 210,
    }),
  ).rejects.toThrow("Unauthorized");
  expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
    submissionStatus: "unknown",
  });
});

test("does not send unsigned, altered, expired, or wrong-sequence extension envelopes", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  const member = asWallet(t, submission.sourceAddress);
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.preparation.unsignedXdr,
  };
  expect(await member.action(api.contract_ops.action.submitExtension, args)).toEqual({
    status: "invalid_envelope",
  });
  expect(submission.rpc.sendCount()).toBe(0);

  const changedSequence = installExtensionSimulationRpc(submission.sourceAddress, {
    accountSequence: "9007199254740994",
    ledgerLatest: 210,
  });
  expect(
    await member.action(api.contract_ops.action.submitExtension, {
      ...args,
      signedXdr: submission.signedXdr,
    }),
  ).toEqual({ status: "stale" });
  expect(changedSequence.sendCount()).toBe(0);
});

test("rechecks the account sequence after Testnet preflight and records a proven unsent result", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t, {
    sequenceAfterFirstLedgerRead: "9007199254740994",
  });
  const member = asWallet(t, submission.sourceAddress);
  const result = await member.action(api.contract_ops.action.submitExtension, {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  });

  expect(result).toEqual({
    status: "not_sent",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(submission.rpc.sendCount()).toBe(0);
  expect(await t.run((ctx) => ctx.db.get(submission.preparation.preparationId))).toMatchObject({
    claimedAt: expect.any(Number),
    submissionStatus: "not_sent",
    submissionUpdatedAt: expect.any(Number),
  });
});

test("recovers a lost send response by hash and never resends the claimed envelope", async () => {
  const t = convexTest(schema, modules);
  const submission = await preparedSignedExtension(t);
  const member = asWallet(t, submission.sourceAddress);
  const rpc = installExtensionSimulationRpc(submission.sourceAddress, {
    sendMode: "timeout",
    ledgerLatest: 210,
  });
  const args = {
    projectId: submission.tracked.projectId,
    preparationId: submission.preparation.preparationId,
    signedXdr: submission.signedXdr,
  };
  expect(await member.action(api.contract_ops.action.submitExtension, args)).toEqual({
    status: "unknown",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(rpc.sendCount()).toBe(1);
  expect(rpc.submittedHashes()).toEqual([submission.preparation.preparedHash]);
  expect(rpc.lookupHashes()).toEqual([submission.preparation.preparedHash]);
  expect(await member.action(api.contract_ops.action.submitExtension, args)).toEqual({
    status: "unknown",
    transactionHash: submission.preparation.preparedHash,
  });
  expect(rpc.sendCount()).toBe(1);
  expect(rpc.lookupCount()).toBe(1);

  const recoveryRpc = installExtensionSimulationRpc(submission.sourceAddress, {
    receiptStatus: "SUCCESS",
    receiptEnvelopeXdr: submission.signedXdr,
    inclusionLedger: 211,
    ledgerLatest: 212,
  });
  expect(
    await member.action(api.contract_ops.action.reconcileExtension, {
      projectId: args.projectId,
      preparationId: args.preparationId,
    }),
  ).toMatchObject({
    status: "confirmed",
    transactionHash: submission.preparation.preparedHash,
    inclusionLedger: 211,
  });
  expect(recoveryRpc.sendCount()).toBe(0);
  expect(recoveryRpc.lookupHashes()).toEqual([submission.preparation.preparedHash]);
});

test.each(["instance", "code"] as const)(
  "prepares the verified %s entry and stores the simulated wallet review",
  async (entryKind) => {
    vi.useFakeTimers();
    vi.setSystemTime(OBSERVATION.observedAt);
    const t = convexTest(schema, modules);
    const tracked = await seedExtensionHash(t);
    const observation = {
      ...OBSERVATION,
      observedLedger: 201,
      remainingLedgers: 39,
      observedAt: Date.now(),
    };
    setReading({ ok: true, outcome: "success", instance: observation, code: observation });
    installExtensionSimulationRpc();

    const result = await asWallet(t, OWNER).action(api.contract_ops.action.prepareExtension, {
      ...extensionArgs(tracked, entryKind),
      extendTo: 1_000,
    });
    expect(result.status).toBe("prepared");
    if (result.status !== "prepared") throw new Error("Expected prepared extension");

    const envelope = xdr.TransactionEnvelope.fromXDR(result.unsignedXdr, "base64");
    expect(envelope.switch().name).toBe("envelopeTypeTx");
    if (envelope.switch().name !== "envelopeTypeTx") throw new Error("Expected transaction");
    const tx = envelope.v1().tx();
    expect(envelope.v1().signatures()).toHaveLength(0);
    expect(new Transaction(result.unsignedXdr, Networks.TESTNET).source).toBe(OWNER);
    expect(tx.operations()).toHaveLength(1);
    expect(tx.operations()[0]?.body().switch().name).toBe("extendFootprintTtl");
    expect(tx.operations()[0]?.body().extendFootprintTtlOp().extendTo()).toBe(1_000);

    const expectedKey =
      entryKind === "instance"
        ? deriveContractInstanceKey(CONTRACT_ID)
        : deriveContractCodeKey(OBSERVATION.wasmHash);
    const footprint = tx.ext().sorobanData().resources().footprint();
    expect(footprint.readOnly()).toHaveLength(1);
    expect(footprint.readWrite()).toHaveLength(0);
    expect(footprint.readOnly()[0]?.toXDR("base64")).toBe(expectedKey.toXDR("base64"));
    expect(new Transaction(result.unsignedXdr, Networks.TESTNET).hash().toString("hex")).toBe(
      result.preparedHash,
    );
    expect(result.review).toMatchObject({
      network: "testnet",
      entryKind,
      extendTo: 1_000,
      simulationLedger: 206,
      inclusionFeeStroops: 100,
      resourceFeeStroops: "12345",
      totalFeeStroops: 12_445,
    });

    const saved = await t.run((ctx) => ctx.db.get(result.preparationId));
    expect(saved).toMatchObject({
      preparedHash: result.preparedHash,
      expiresAt: result.expiresAt,
      intent: {
        extendTo: 1_000,
        simulationLedger: 206,
        inclusionFeeStroops: 100,
        resourceFeeStroops: "12345",
        totalFeeStroops: 12_445,
      },
    });
    expect(saved).not.toHaveProperty("unsignedXdr");
  },
);

test("preparation rejects invalid lifetimes and simulation failures without storing a record", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const t = convexTest(schema, modules);
  const tracked = await seedExtensionHash(t);
  const owner = asWallet(t, OWNER);
  installExtensionSimulationRpc();
  await expect(
    owner.action(api.contract_ops.action.prepareExtension, {
      ...extensionArgs(tracked, "instance"),
      extendTo: 0,
    }),
  ).resolves.toEqual({ status: "invalid_target" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();

  const observation = {
    ...OBSERVATION,
    observedLedger: 201,
    remainingLedgers: 39,
    observedAt: Date.now(),
  };
  setReading({ ok: true, outcome: "success", instance: observation, code: observation });
  installExtensionSimulationRpc(OWNER, { failSimulation: true });
  await expect(
    owner.action(api.contract_ops.action.prepareExtension, {
      ...extensionArgs(tracked, "instance"),
      extendTo: 1_000,
    }),
  ).resolves.toEqual({ status: "unavailable" });
  expect(await t.run((ctx) => ctx.db.query("contractOpsExtensionPreparations").collect())).toEqual(
    [],
  );
});

test("preparation denies viewers and a mismatched source before the live RPC read", async () => {
  const t = convexTest(schema, modules);
  const tracked = await seedExtensionHash(t);
  const viewer = Keypair.random().publicKey();
  await t.run((ctx) =>
    ctx.db.insert("projectMemberships", {
      projectId: tracked.projectId,
      walletAddress: viewer,
      role: "viewer",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  installExtensionSimulationRpc();

  await expect(
    asWallet(t, viewer).action(api.contract_ops.action.prepareExtension, {
      ...extensionArgs(tracked, "instance"),
      sourceAddress: viewer,
      extendTo: 1_000,
    }),
  ).resolves.toEqual({ status: "unauthorized" });
  await expect(
    asWallet(t, OWNER).action(api.contract_ops.action.prepareExtension, {
      ...extensionArgs(tracked, "instance"),
      sourceAddress: viewer,
      extendTo: 1_000,
    }),
  ).resolves.toEqual({ status: "unauthorized" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();
});

test.each(["membership revoked", "Registry link changed"] as const)(
  "preparation rechecks access after simulation when %s",
  async (change) => {
    vi.useFakeTimers();
    vi.setSystemTime(OBSERVATION.observedAt);
    const t = convexTest(schema, modules);
    const tracked = await seedExtensionHash(t);
    const editor = Keypair.random().publicKey();
    const membershipId = await t.run((ctx) =>
      ctx.db.insert("projectMemberships", {
        projectId: tracked.projectId,
        walletAddress: editor,
        role: "editor",
        addedBy: OWNER,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    const observation = {
      ...OBSERVATION,
      observedLedger: 201,
      remainingLedgers: 39,
      observedAt: Date.now(),
    };
    setReading({ ok: true, outcome: "success", instance: observation, code: observation });
    const rpc = installExtensionSimulationRpc(editor, { holdSimulation: true });
    const pending = asWallet(t, editor).action(api.contract_ops.action.prepareExtension, {
      ...extensionArgs(tracked, "instance"),
      sourceAddress: editor,
      extendTo: 1_000,
    });
    await rpc.simulationStarted;
    if (change === "membership revoked") {
      await t.run((ctx) => ctx.db.delete(membershipId));
    } else {
      await t.run((ctx) => ctx.db.patch(tracked.projectContractId, { updatedAt: Date.now() + 1 }));
    }
    rpc.releaseSimulation();

    await expect(pending).resolves.toEqual({ status: "stale" });
    expect(
      await t.run((ctx) => ctx.db.query("contractOpsExtensionPreparations").collect()),
    ).toEqual([]);
  },
);

test.each(["instance", "code"] as const)(
  "stores the verified %s snapshot independently of subsequent checker updates",
  async (entryKind) => {
    vi.useFakeTimers();
    vi.setSystemTime(OBSERVATION.observedAt);
    const t = convexTest(schema, modules);
    const owner = asWallet(t, OWNER);
    const args = await verifiedPreparation(t, await seedExtensionHash(t), entryKind);
    const { projectId, trackerId } = args.target;
    const tracker = await t.run((ctx) => ctx.db.get(trackerId));
    const preparationId = await owner.mutation(storeExtensionPreparation, args);
    expect(await t.run((ctx) => ctx.db.get(trackerId))).toEqual(tracker);

    const claim = { projectId, preparationId, preparedHash: args.preparedHash };
    expect(await owner.mutation(claimExtensionPreparation, claim)).toBe(true);
    vi.advanceTimersByTime(120_000);
    const refreshed = {
      ...STORED_OBSERVATION,
      observedLedger: 210,
      liveUntilLedgerSeq: 400,
      observedAt: Date.now(),
    };
    setReading({
      ok: true,
      outcome: "success",
      instance: { ...refreshed, remainingLedgers: 190 },
      code: { ...refreshed, remainingLedgers: 190 },
    });
    await t.action(internal.contract_ops.action.runScheduledChecks, {});
    expect((await t.run((ctx) => ctx.db.get(trackerId)))?.lastGoodCode).toEqual(refreshed);
    const saved = await t.run((ctx) => ctx.db.get(preparationId));
    const { status: _status, ...snapshot } = args.target;
    expect(saved).toEqual({
      _id: preparationId,
      _creationTime: expect.any(Number),
      ...snapshot,
      preparedHash: args.preparedHash,
      expiresAt: args.expiresAt,
      intent: args.intent,
      claimedAt: OBSERVATION.observedAt,
    });
  },
);

test("concurrent preparation retries reuse one record and only one claim succeeds", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const args = await verifiedPreparation(t, await seedExtensionHash(t));
  const [preparationId, retryId] = await Promise.all([
    owner.mutation(storeExtensionPreparation, args),
    owner.mutation(storeExtensionPreparation, {
      ...args,
      preparedHash: args.preparedHash.toUpperCase(),
    }),
  ]);
  expect(retryId).toBe(preparationId);
  await expect(
    owner.mutation(storeExtensionPreparation, {
      ...args,
      expiresAt: args.expiresAt - 1,
    }),
  ).rejects.toThrow("Extension preparation unavailable");
  const claim = {
    projectId: args.target.projectId,
    preparationId,
    preparedHash: args.preparedHash,
  };
  const results = await Promise.all([
    owner.mutation(claimExtensionPreparation, claim),
    owner.mutation(claimExtensionPreparation, claim),
  ]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await owner.mutation(claimExtensionPreparation, claim)).toBe(false);
  await expect(owner.mutation(storeExtensionPreparation, args)).rejects.toThrow(
    "An extension submission is unresolved",
  );
});

test("blocks claiming an older preparation when a newer preparation is already saved", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const tracked = await seedExtensionHash(t);
  const older = await verifiedPreparation(t, tracked);
  const newer = { ...older, preparedHash: "c".repeat(64) };
  const olderId = await owner.mutation(storeExtensionPreparation, older);
  const newerId = await owner.mutation(storeExtensionPreparation, newer);

  expect(
    await owner.mutation(claimExtensionPreparation, {
      projectId: older.target.projectId,
      preparationId: olderId,
      preparedHash: older.preparedHash,
    }),
  ).toBe(true);
  await expect(
    owner.mutation(claimExtensionPreparation, {
      projectId: newer.target.projectId,
      preparationId: newerId,
      preparedHash: newer.preparedHash,
    }),
  ).rejects.toThrow("An extension submission is unresolved");
});

test("blocks a new preparation until the claimed submission has a resolved outcome", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const args = await verifiedPreparation(t, await seedExtensionHash(t));
  const preparationId = await owner.mutation(storeExtensionPreparation, args);
  const claim = {
    projectId: args.target.projectId,
    preparationId,
    preparedHash: args.preparedHash,
  };

  expect(await owner.mutation(claimExtensionPreparation, claim)).toBe(true);
  await expect(
    owner.mutation(storeExtensionPreparation, {
      ...args,
      preparedHash: "d".repeat(64),
    }),
  ).rejects.toThrow("An extension submission is unresolved");

  await owner.mutation(recordExtensionSubmission, {
    projectId: args.target.projectId,
    preparationId,
    preparedHash: args.preparedHash,
    status: "not_sent",
  });
  await expect(
    owner.mutation(storeExtensionPreparation, {
      ...args,
      preparedHash: "d".repeat(64),
    }),
  ).resolves.toBeDefined();
});

test("keeps the first terminal receipt when a delayed submission result arrives", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const args = await verifiedPreparation(t, await seedExtensionHash(t));
  const preparationId = await owner.mutation(storeExtensionPreparation, args);
  const claim = {
    projectId: args.target.projectId,
    preparationId,
    preparedHash: args.preparedHash,
  };
  expect(await owner.mutation(claimExtensionPreparation, claim)).toBe(true);

  const receiptArgs = {
    ...claim,
    status: "confirmed" as const,
    inclusionLedger: 210,
  };
  expect(await owner.mutation(recordExtensionSubmission, receiptArgs)).toEqual({
    status: "confirmed",
    inclusionLedger: 210,
  });
  expect(
    await owner.mutation(recordExtensionSubmission, {
      ...claim,
      status: "rejected",
    }),
  ).toEqual({ status: "confirmed", inclusionLedger: 210 });
});

test("a second project cannot reuse the hash or claim another project's preparation", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const first = await verifiedPreparation(t, await seedExtensionHash(t));
  const second = await verifiedPreparation(t, await seedExtensionHash(t));
  const preparationId = await owner.mutation(storeExtensionPreparation, first);
  await expect(owner.mutation(storeExtensionPreparation, second)).rejects.toThrow(
    "Extension preparation unavailable",
  );
  await expect(
    owner.mutation(storeExtensionPreparation, {
      ...first,
      target: { ...first.target, projectId: second.target.projectId },
    }),
  ).rejects.toThrow("Extension target unavailable");
  const claim = {
    projectId: first.target.projectId,
    preparationId,
    preparedHash: first.preparedHash,
  };
  await expect(
    owner.mutation(claimExtensionPreparation, {
      ...claim,
      projectId: second.target.projectId,
    }),
  ).rejects.toThrow("Extension preparation unavailable");
  await expect(
    owner.mutation(claimExtensionPreparation, {
      ...claim,
      preparedHash: "c".repeat(64),
    }),
  ).rejects.toThrow("Extension preparation unavailable");
  expect(await owner.mutation(claimExtensionPreparation, claim)).toBe(true);
});

test("only the preparing editor can claim while their project access remains active", async () => {
  const t = convexTest(schema, modules);
  const editor = Keypair.random().publicKey();
  const tracked = await seedExtensionHash(t);
  const membershipId = await t.run((ctx) =>
    ctx.db.insert("projectMemberships", {
      projectId: tracked.projectId,
      walletAddress: editor,
      role: "editor",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const member = asWallet(t, editor);
  const owner = asWallet(t, OWNER);
  const args = await verifiedPreparation(t, tracked, "instance", editor);
  await expect(t.mutation(storeExtensionPreparation, args)).rejects.toThrow(
    "Extension target unavailable",
  );
  await expect(owner.mutation(storeExtensionPreparation, args)).rejects.toThrow(
    "Extension target unavailable",
  );
  const preparationId = await member.mutation(storeExtensionPreparation, args);
  const claim = { projectId: tracked.projectId, preparationId, preparedHash: args.preparedHash };
  await expect(owner.mutation(claimExtensionPreparation, claim)).rejects.toThrow(
    "Extension target unavailable",
  );
  await t.run((ctx) => ctx.db.patch(membershipId, { role: "viewer" }));
  await expect(member.mutation(claimExtensionPreparation, claim)).rejects.toThrow(
    "Extension target unavailable",
  );
  expect((await t.run((ctx) => ctx.db.get(preparationId)))?.claimedAt).toBeUndefined();
});

test("preparation rejects invalid hashes, keys, baseline arithmetic and expiry bounds", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const args = await verifiedPreparation(t, await seedExtensionHash(t));
  const { target } = args;
  for (const invalid of [
    { ...args, preparedHash: "invalid" },
    { ...args, intent: { ...args.intent, extendTo: 40 } },
    { ...args, intent: { ...args.intent, totalFeeStroops: 100 } },
    { ...args, target: { ...target, entryKind: "code" as const } },
    { ...args, target: { ...target, ledgerKeyXdr: "malformed" } },
    { ...args, target: { ...target, baseline: { ...target.baseline, remainingLedgers: 41 } } },
    {
      ...args,
      target: { ...target, baseline: { ...target.baseline, observedAt: Date.now() + 1 } },
    },
    { ...args, expiresAt: Date.now() },
    { ...args, expiresAt: Date.now() + 300_001 },
    { ...args, expiresAt: Number.NaN },
  ]) {
    await expect(owner.mutation(storeExtensionPreparation, invalid)).rejects.toThrow();
  }
  await expect(
    owner.mutation(storeExtensionPreparation, {
      ...args,
      target: {
        ...target,
        baseline: { ...target.baseline, observedLedger: 199, remainingLedgers: 41 },
      },
    }),
  ).rejects.toThrow("Invalid extension baseline or expiry");
  const preparationId = await owner.mutation(storeExtensionPreparation, args);
  vi.setSystemTime(args.expiresAt);
  await expect(
    owner.mutation(claimExtensionPreparation, {
      projectId: target.projectId,
      preparationId,
      preparedHash: args.preparedHash,
    }),
  ).rejects.toThrow("Extension preparation expired");
  expect((await t.run((ctx) => ctx.db.get(preparationId)))?.claimedAt).toBeUndefined();
});

test("storage and claim recheck the Registry revision and tracked executable", async () => {
  const t = convexTest(schema, modules);
  const owner = asWallet(t, OWNER);
  const args = await verifiedPreparation(t, await seedExtensionHash(t), "code");
  const { projectId, projectContractId, projectContractUpdatedAt, trackerId } = args.target;
  const preparationId = await owner.mutation(storeExtensionPreparation, args);
  const claim = { projectId, preparationId, preparedHash: args.preparedHash };
  await t.run((ctx) =>
    ctx.db.patch(projectContractId, { updatedAt: projectContractUpdatedAt + 1 }),
  );
  await expect(owner.mutation(storeExtensionPreparation, args)).rejects.toThrow(
    "Extension target unavailable",
  );
  await expect(owner.mutation(claimExtensionPreparation, claim)).rejects.toThrow(
    "Extension target unavailable",
  );
  const newer = await verifiedPreparation(t, await seedExtensionHash(t));
  const updated = { ...newer, preparedHash: "e".repeat(64) };
  const newId = await owner.mutation(storeExtensionPreparation, updated);
  await t.run((ctx) =>
    ctx.db.patch(newer.target.trackerId, {
      lastGoodInstance: { ...STORED_OBSERVATION, wasmHash: "f".repeat(64), observedLedger: 201 },
    }),
  );
  await expect(owner.mutation(storeExtensionPreparation, updated)).rejects.toThrow(
    "Extension target unavailable",
  );
  await expect(
    owner.mutation(claimExtensionPreparation, {
      projectId: newer.target.projectId,
      preparationId: newId,
      preparedHash: updated.preparedHash,
    }),
  ).rejects.toThrow("Extension target unavailable");
  expect((await t.run((ctx) => ctx.db.get(trackerId)))?.lastGoodCode).toEqual(STORED_OBSERVATION);
});

test("live extension verification rejects missing pins, wrong entries, stale reads, and hash changes", async () => {
  const t = convexTest(schema, modules);
  const unseeded = await createTrackedTarget(t);
  const unseededResult = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(unseeded, "instance"),
  );
  expect(unseededResult).toEqual({ status: "unavailable" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();

  const target = await seedExtensionHash(t);
  const args = extensionArgs(target, "code");
  const wrongPin = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    { ...args, expectedWasmHash: "b".repeat(64) },
  );
  expect(wrongPin).toEqual({ status: "stale" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();

  const now = Date.now();
  setReading({
    ok: true,
    outcome: "instance_only",
    instance: { ...OBSERVATION, observedLedger: 210, observedAt: now },
  });
  const unavailableCode = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    args,
  );
  expect(unavailableCode).toEqual({ status: "unavailable" });

  setReading({
    ok: true,
    outcome: "code_only",
    code: { ...OBSERVATION, observedLedger: 210, observedAt: now - 5 * 60_000 },
  });
  const staleCode = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    args,
  );
  expect(staleCode).toEqual({ status: "unavailable" });

  setReading({ ok: false, reason: "wasm_hash_mismatch" });
  const replaced = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "instance"),
  );
  expect(replaced).toEqual({ status: "unavailable" });

  setReading({ ok: true, outcome: "unsupported" });
  const unsupported = await asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "instance"),
  );
  expect(unsupported).toEqual({ status: "unsupported" });
});

test("live extension verification detects newer tracker observations during RPC", async () => {
  const t = convexTest(schema, modules);
  const target = await seedExtensionHash(t);
  let releaseRead!: (result: TestnetContractOpsTtlResult) => void;
  const pendingRead = new Promise<TestnetContractOpsTtlResult>((resolve) => {
    releaseRead = resolve;
  });
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(pendingRead);

  const pending = asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "instance"),
  );
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1));
  await t.run(async (ctx) => {
    const tracker = await ctx.db.get("contractOpsTrackers", target.trackerId);
    const link = await ctx.db.get("projectContracts", target.projectContractId);
    if (!tracker || !link) throw new Error("Expected tracker and Registry link");
    await ctx.db.patch(tracker._id, {
      lastGoodInstance: { ...STORED_OBSERVATION, observedLedger: 220 },
      lastGoodCode: { ...STORED_OBSERVATION, observedLedger: 220 },
    });
    expect(link.status).toBe("active");
  });
  releaseRead({
    ok: true,
    outcome: "success",
    instance: { ...OBSERVATION, observedLedger: 215, remainingLedgers: 25, observedAt: Date.now() },
    code: { ...OBSERVATION, observedLedger: 215, remainingLedgers: 25, observedAt: Date.now() },
  });

  await expect(pending).resolves.toEqual({ status: "stale" });
});

test("live extension verification rejects a link revision changed during RPC", async () => {
  const t = convexTest(schema, modules);
  const target = await seedExtensionHash(t);
  let releaseRead!: (result: TestnetContractOpsTtlResult) => void;
  const pendingRead = new Promise<TestnetContractOpsTtlResult>((resolve) => {
    releaseRead = resolve;
  });
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(pendingRead);

  const pending = asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(target, "instance"),
  );
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1));
  await t.run(async (ctx) => {
    const link = await ctx.db.get("projectContracts", target.projectContractId);
    if (!link) throw new Error("Expected Registry link");
    await ctx.db.patch(link._id, { updatedAt: link.updatedAt + 1 });
  });
  releaseRead({
    ok: true,
    outcome: "success",
    instance: { ...OBSERVATION, observedLedger: 210, observedAt: Date.now() },
    code: { ...OBSERVATION, observedLedger: 210, observedAt: Date.now() },
  });

  await expect(pending).resolves.toEqual({ status: "stale" });
});

test("live extension verification rechecks membership and tracker identity after RPC", async () => {
  const t = convexTest(schema, modules);
  const target = await seedExtensionHash(t);
  const editor = Keypair.random().publicKey();
  const membershipId = await t.run((ctx) =>
    ctx.db.insert("projectMemberships", {
      projectId: target.projectId,
      walletAddress: editor,
      role: "editor",
      addedBy: OWNER,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  let releaseEditorRead!: (result: TestnetContractOpsTtlResult) => void;
  const pendingEditorRead = new Promise<TestnetContractOpsTtlResult>((resolve) => {
    releaseEditorRead = resolve;
  });
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(pendingEditorRead);
  const editorArgs = { ...extensionArgs(target, "instance"), sourceAddress: editor };
  const pendingEditor = asWallet(t, editor).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    editorArgs,
  );
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1));
  await t.run((ctx) => ctx.db.delete(membershipId));
  releaseEditorRead({
    ok: true,
    outcome: "success",
    instance: { ...OBSERVATION, observedLedger: 210, observedAt: Date.now() },
    code: { ...OBSERVATION, observedLedger: 210, observedAt: Date.now() },
  });
  await expect(pendingEditor).resolves.toEqual({ status: "unauthorized" });

  vi.clearAllMocks();
  const secondTarget = await seedExtensionHash(t);
  let releaseRemovedRead!: (result: TestnetContractOpsTtlResult) => void;
  const pendingRemovedRead = new Promise<TestnetContractOpsTtlResult>((resolve) => {
    releaseRemovedRead = resolve;
  });
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(pendingRemovedRead);
  const pendingRemoved = asWallet(t, OWNER).action(
    internal.contract_ops.action.verifyLiveExtensionTarget,
    extensionArgs(secondTarget, "instance"),
  );
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1));
  await t.run((ctx) => ctx.db.delete(secondTarget.trackerId));
  releaseRemovedRead({
    ok: true,
    outcome: "success",
    instance: { ...OBSERVATION, observedLedger: 210, observedAt: Date.now() },
    code: { ...OBSERVATION, observedLedger: 210, observedAt: Date.now() },
  });
  await expect(pendingRemoved).resolves.toEqual({ status: "stale" });
});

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
  expect(tracker?.nextCheckAt).toBe((tracker?.updatedAt ?? 0) + 120_000);
});

test("initial and repeated low readings persist one warning slot per entry", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  await t.run((ctx) =>
    ctx.db.patch(target.projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 40, revision: 1 },
    }),
  );
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  const started = await asWallet(t, OWNER).action(api.contract_ops.action.startTracking, target);
  expect(started.status).toBe("tracked");
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  const initial = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(initial?.warningEvaluation).toEqual({
    policyRevision: 1,
    instance: {
      policyRevision: 1,
      state: "active",
      firstLowAt: OBSERVATION.observedAt,
      lastLowAt: OBSERVATION.observedAt,
    },
    code: {
      policyRevision: 1,
      state: "active",
      firstLowAt: OBSERVATION.observedAt,
      lastLowAt: OBSERVATION.observedAt,
    },
  });

  await vi.advanceTimersByTimeAsync(30_001);
  const repeatedObservation = { ...OBSERVATION, observedAt: Date.now() };
  setReading({
    ok: true,
    outcome: "success",
    instance: repeatedObservation,
    code: repeatedObservation,
  });
  await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });
  const repeated = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(repeated?.warningEvaluation?.instance).toEqual({
    policyRevision: 1,
    state: "active",
    firstLowAt: OBSERVATION.observedAt,
    lastLowAt: repeatedObservation.observedAt,
  });
  expect(repeated?.warningEvaluation?.code).toEqual(repeated?.warningEvaluation?.instance);
});

test("unavailable reads suspend both warnings and fresh recovery resumes their identity", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  await t.run((ctx) =>
    ctx.db.patch(target.projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 40, revision: 1 },
    }),
  );
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await asWallet(t, OWNER).action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  const firstLowAt = Date.now();

  await vi.advanceTimersByTimeAsync(30_001);
  setReading({ ok: false, reason: "timeout" });
  await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });
  const suspended = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(suspended?.warningEvaluation?.instance).toMatchObject({
    policyRevision: 1,
    state: "suspended",
    firstLowAt,
    suspendedAt: Date.now(),
  });

  await vi.advanceTimersByTimeAsync(30_001);
  const recovered = { ...OBSERVATION, observedAt: Date.now() };
  setReading({ ok: true, outcome: "success", instance: recovered, code: recovered });
  await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });
  const resumed = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(resumed?.warningEvaluation?.instance).toEqual({
    policyRevision: 1,
    state: "active",
    firstLowAt,
    lastLowAt: recovered.observedAt,
  });
});

test("a current healthy observation resolves the corresponding warning slot", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  await t.run((ctx) =>
    ctx.db.patch(target.projectId, {
      contractOpsWarningPolicy: { thresholdLedgers: 40, revision: 1 },
    }),
  );
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await asWallet(t, OWNER).action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");

  await vi.advanceTimersByTimeAsync(30_001);
  const healthyInstance = {
    ...OBSERVATION,
    liveUntilLedgerSeq: 300,
    observedAt: Date.now(),
  };
  setReading({
    ok: true,
    outcome: "instance_only",
    instance: healthyInstance,
  });
  await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.warningEvaluation?.instance).toMatchObject({
    policyRevision: 1,
    state: "resolved",
    resolvedAt: Date.now(),
  });
  expect(tracker?.warningEvaluation?.code?.state).toBe("suspended");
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
    expect(tracker?.nextCheckAt).toBe((tracker?.updatedAt ?? 0) + 120_000);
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
  vi.useFakeTimers();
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

  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await asWallet(t, OWNER).action(api.contract_ops.action.startTracking, target);
  expect(started.status).toBe("tracked");
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  const trackerId = started.trackerId;
  expect(
    await asWallet(t, viewer).action(api.contract_ops.action.refresh, {
      projectId: target.projectId,
      trackerId,
    }),
  ).toEqual({ status: "unauthorized" });
  expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30_001);
  setReading({ ok: false, reason: "timeout" });
  expect(
    await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
      projectId: target.projectId,
      trackerId,
    }),
  ).toEqual({ status: "refreshed", trackerId });
  const page = await asWallet(t, OWNER).query(api.contract_ops.query.listByProject, {
    projectId: target.projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(page.page).toEqual([
    {
      trackerId,
      projectContractId: target.projectContractId,
      contractId: CONTRACT_ID,
      network: "testnet",
      linkEligible: true,
      warningEvaluationPending: false,
      warnings: {},
      latestAttempt: { outcome: "unavailable", attemptedAt: expect.any(Number) },
      lastGoodInstance: {
        liveUntilLedgerSeq: 240,
        observedLedger: 200,
        observedAt: OBSERVATION.observedAt,
        wasmHash: "a".repeat(64),
      },
      lastGoodCode: {
        liveUntilLedgerSeq: 240,
        observedLedger: 200,
        observedAt: OBSERVATION.observedAt,
        wasmHash: "a".repeat(64),
      },
    },
  ]);
});

test("unauthenticated and non-member callers cannot start or refresh contracts", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const stranger = Keypair.random().publicKey();
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );

  expect(await t.action(api.contract_ops.action.startTracking, target)).toEqual({
    status: "unauthorized",
  });
  expect(
    await t.action(api.contract_ops.action.refresh, {
      projectId: target.projectId,
      trackerId,
    }),
  ).toEqual({ status: "unauthorized" });
  expect(await asWallet(t, stranger).action(api.contract_ops.action.startTracking, target)).toEqual(
    {
      status: "unauthorized",
    },
  );
  expect(
    await asWallet(t, stranger).action(api.contract_ops.action.refresh, {
      projectId: target.projectId,
      trackerId,
    }),
  ).toEqual({ status: "unauthorized" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();
});

test("cross-project links and trackers are rejected before the RPC read", async () => {
  const t = convexTest(schema, modules);
  const first = await createTarget(t);
  const second = await createTarget(t);
  await asWallet(t, OWNER).mutation(internal.contract_ops.mutation.startTracking, first);
  const secondTracker = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    second,
  );

  expect(
    await asWallet(t, OWNER).action(api.contract_ops.action.startTracking, {
      projectId: first.projectId,
      projectContractId: second.projectContractId,
    }),
  ).toEqual({ status: "unavailable" });
  expect(
    await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
      projectId: first.projectId,
      trackerId: secondTracker,
    }),
  ).toEqual({ status: "unavailable" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();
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
  const dueTrackers = await t.run(
    async (ctx) =>
      await ctx.db
        .query("contractOpsTrackers")
        .withIndex("by_next_check_at", (q) => q.gt("nextCheckAt", undefined))
        .take(10),
  );
  expect(dueTrackers).toHaveLength(0);
  releaseReading?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  expect(await pending).toEqual({ status: "stale" });
  expect(await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId))).toBeNull();
  expect(
    await t.run((ctx) => ctx.db.get("projectContracts", target.projectContractId)),
  ).not.toBeNull();
});

test("scheduled and manual refreshes share one fenced tracker lease", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(trackerId, { nextCheckAt: Date.now() - 1 });
  });

  const scheduled = await t.mutation(internal.contract_ops.action_internal.claimScheduledRefresh, {
    trackerId,
  });
  expect(scheduled.status).toBe("claimed");
  if (scheduled.status !== "claimed") throw new Error("Expected scheduled lease");

  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  expect(
    await asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
      projectId: target.projectId,
      trackerId,
    }),
  ).toMatchObject({ status: "cooldown" });
  expect(readTestnetContractOpsTtl).not.toHaveBeenCalled();

  const staleTokenCompletion = await t.mutation(
    internal.contract_ops.action_internal.completeRefresh,
    {
      trackerId,
      leaseToken: "different-claim",
      outcome: "success",
      instance: STORED_OBSERVATION,
      code: STORED_OBSERVATION,
    },
  );
  expect(staleTokenCompletion).toEqual({ status: "stale" });

  const completed = await t.mutation(internal.contract_ops.action_internal.completeRefresh, {
    trackerId,
    leaseToken: scheduled.leaseToken,
    outcome: "success",
    instance: STORED_OBSERVATION,
    code: STORED_OBSERVATION,
  });
  expect(completed).toEqual({ status: "completed", trackerId });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.refreshLease).toBeUndefined();
  expect(tracker?.lastGoodInstance?.observedLedger).toBe(OBSERVATION.observedLedger);
});

test("a scheduled lease can be replaced at expiry and rejects the prior completion", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(trackerId, { nextCheckAt: Date.now() - 1 });
  });

  const first = await t.mutation(internal.contract_ops.action_internal.claimScheduledRefresh, {
    trackerId,
  });
  expect(first.status).toBe("claimed");
  if (first.status !== "claimed") throw new Error("Expected first lease");
  await t.run(async (ctx) => {
    const tracker = await ctx.db.get("contractOpsTrackers", trackerId);
    if (!tracker?.refreshLease) throw new Error("Missing tracker lease");
    await ctx.db.patch(trackerId, {
      refreshLease: { ...tracker.refreshLease, expiresAt: Date.now() },
    });
  });

  const second = await t.mutation(internal.contract_ops.action_internal.claimScheduledRefresh, {
    trackerId,
  });
  expect(second.status).toBe("claimed");
  if (second.status !== "claimed") throw new Error("Expected replacement lease");
  expect(second.leaseToken).not.toBe(first.leaseToken);
  expect(
    await t.mutation(internal.contract_ops.action_internal.completeRefresh, {
      trackerId,
      leaseToken: first.leaseToken,
      outcome: "success",
      instance: STORED_OBSERVATION,
      code: STORED_OBSERVATION,
    }),
  ).toEqual({ status: "stale" });
});

test("a manual refresh lease blocks scheduled dispatch until manual completion", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(trackerId, { nextCheckAt: Date.now() - 1 });
  });
  let releaseReading: ((result: TestnetContractOpsTtlResult) => void) | undefined;
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(
    new Promise((resolve) => {
      releaseReading = resolve;
    }),
  );

  const pendingRefresh = asWallet(t, OWNER).action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId,
  });
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(1));
  expect(
    await t.mutation(internal.contract_ops.action_internal.claimScheduledRefresh, { trackerId }),
  ).toEqual({ status: "busy" });

  releaseReading?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  expect(await pendingRefresh).toEqual({ status: "refreshed", trackerId });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.refreshLease).toBeUndefined();
});

test("refresh merge preserves regressed readings and rejects code with a mismatched WASM hash", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(trackerId, {
      lastGoodInstance: STORED_OBSERVATION,
      lastGoodCode: { ...STORED_OBSERVATION, observedLedger: 210 },
      nextCheckAt: Date.now() - 1,
    });
  });
  const claim = await t.mutation(internal.contract_ops.action_internal.claimScheduledRefresh, {
    trackerId,
  });
  if (claim.status !== "claimed") throw new Error("Expected scheduled lease");
  const newerInstance = {
    ...STORED_OBSERVATION,
    observedLedger: 220,
    liveUntilLedgerSeq: 260,
    wasmHash: "b".repeat(64),
  };
  const mismatchedCode = {
    ...STORED_OBSERVATION,
    observedLedger: 220,
    liveUntilLedgerSeq: 270,
  };
  expect(
    await t.mutation(internal.contract_ops.action_internal.completeRefresh, {
      trackerId,
      leaseToken: claim.leaseToken,
      outcome: "success",
      instance: newerInstance,
      code: mismatchedCode,
    }),
  ).toEqual({ status: "completed", trackerId });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.lastGoodInstance).toEqual(newerInstance);
  expect(tracker?.lastGoodCode).toEqual({ ...STORED_OBSERVATION, observedLedger: 210 });
  expect(tracker?.latestAttempt?.outcome).toBe("instance_only");
});

test("scheduled worker processes no more than twelve due trackers", async () => {
  const t = convexTest(schema, modules);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T00:00:00.000Z"));
  for (let index = 0; index < 13; index += 1) {
    const target = await createTarget(t);
    const trackerId = await asWallet(t, OWNER).mutation(
      internal.contract_ops.mutation.startTracking,
      target,
    );
    await t.run((ctx) => ctx.db.patch(trackerId, { nextCheckAt: Date.now() - 1 }));
  }
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  const result = await t.action(internal.contract_ops.action.runScheduledChecks, {});

  expect(result).toEqual({
    selected: 12,
    completed: 12,
    partialOrUnavailable: 0,
    skipped: 0,
    failed: 0,
  });
  expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(12);
  const stillDue = await t.run((ctx) =>
    ctx.db
      .query("contractOpsTrackers")
      .withIndex("by_next_check_at", (q) => q.lte("nextCheckAt", Date.now()))
      .collect(),
  );
  expect(stillDue).toHaveLength(1);
});

test("scheduled worker logs one sanitized summary when no trackers are due", async () => {
  const t = convexTest(schema, modules);
  const log = vi.spyOn(console, "info").mockImplementation(() => {});

  await expect(t.action(internal.contract_ops.action.runScheduledChecks, {})).resolves.toEqual({
    selected: 0,
    completed: 0,
    partialOrUnavailable: 0,
    skipped: 0,
    failed: 0,
  });

  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith("contract_ops_scheduled_check", {
    startedAtUtc: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    durationMs: expect.any(Number),
    status: "completed",
    selected: 0,
    completed: 0,
    partialOrUnavailable: 0,
    skipped: 0,
    failed: 0,
  });
  log.mockRestore();
});

test("scheduled worker logs sanitized aggregate counts for an unavailable read", async () => {
  const t = convexTest(schema, modules);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T00:00:00.000Z"));
  const target = await createTarget(t);
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  await t.run((ctx) => ctx.db.patch(trackerId, { nextCheckAt: Date.now() - 1 }));
  const log = vi.spyOn(console, "info").mockImplementation(() => {});
  vi.mocked(readTestnetContractOpsTtl).mockRejectedValue(new Error("private RPC endpoint detail"));

  await t.action(internal.contract_ops.action.runScheduledChecks, {});

  expect(log).toHaveBeenCalledTimes(1);
  const [, summary] = vi.mocked(log).mock.calls[0]!;
  expect(summary).toEqual({
    startedAtUtc: "2026-12-22T00:00:00.000Z",
    durationMs: expect.any(Number),
    status: "completed",
    selected: 1,
    completed: 1,
    partialOrUnavailable: 1,
    skipped: 0,
    failed: 0,
  });
  expect(JSON.stringify(summary)).not.toContain("private RPC endpoint detail");
  log.mockRestore();
});

test("scheduled worker keeps at most three reads in flight and skips ineligible targets", async () => {
  const t = convexTest(schema, modules);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T00:00:00.000Z"));
  for (let index = 0; index < 4; index += 1) {
    const target = await createTarget(t);
    const trackerId = await asWallet(t, OWNER).mutation(
      internal.contract_ops.mutation.startTracking,
      target,
    );
    await t.run((ctx) => ctx.db.patch(trackerId, { nextCheckAt: Date.now() - 1 }));
  }
  const retiredTarget = await createTarget(t);
  const retiredTrackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    retiredTarget,
  );
  const inactiveTarget = await createTarget(t);
  const inactiveTrackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    inactiveTarget,
  );
  await t.run(async (ctx) => {
    await ctx.db.patch(retiredTarget.projectId, { retiredAt: Date.now() });
    await ctx.db.patch(inactiveTarget.projectContractId, { status: "stale" });
    await ctx.db.patch(retiredTrackerId, { nextCheckAt: Date.now() - 1 });
    await ctx.db.patch(inactiveTrackerId, { nextCheckAt: Date.now() - 1 });
  });

  const releases: Array<(result: TestnetContractOpsTtlResult) => void> = [];
  vi.mocked(readTestnetContractOpsTtl).mockImplementation(
    () => new Promise((resolve) => releases.push(resolve)),
  );
  const pending = t.action(internal.contract_ops.action.runScheduledChecks, {});
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(3));
  expect(releases).toHaveLength(3);
  for (const release of releases.splice(0)) {
    release({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  }
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(4));
  releases[0]?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  expect(await pending).toEqual({
    selected: 6,
    completed: 4,
    partialOrUnavailable: 0,
    skipped: 2,
    failed: 0,
  });
  expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(4);
});

test("scheduled worker applies bounded unavailable backoff and resets after recovery", async () => {
  const t = convexTest(schema, modules);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T00:00:00.000Z"));
  const target = await createTarget(t);
  const trackerId = await asWallet(t, OWNER).mutation(
    internal.contract_ops.mutation.startTracking,
    target,
  );
  await t.run((ctx) => ctx.db.patch(trackerId, { nextCheckAt: Date.now() }));

  setReading({ ok: false, reason: "timeout" });
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  let tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.consecutiveUnavailable).toBe(1);
  expect(tracker?.nextCheckAt).toBe(Date.now() + 120_000);

  await vi.advanceTimersByTimeAsync(120_000);
  setReading({ ok: false, reason: "timeout" });
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.consecutiveUnavailable).toBe(2);
  expect(tracker?.nextCheckAt).toBe(Date.now() + 240_000);

  await vi.advanceTimersByTimeAsync(240_000);
  setReading({ ok: false, reason: "timeout" });
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.consecutiveUnavailable).toBe(3);
  expect(tracker?.nextCheckAt).toBe(Date.now() + 300_000);

  await vi.advanceTimersByTimeAsync(300_000);
  setReading({ ok: false, reason: "timeout" });
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.consecutiveUnavailable).toBe(4);
  expect(tracker?.nextCheckAt).toBe(Date.now() + 300_000);

  await vi.advanceTimersByTimeAsync(300_000);
  setReading({ ok: true, outcome: "instance_only", instance: OBSERVATION });
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", trackerId));
  expect(tracker?.consecutiveUnavailable).toBe(0);
  expect(tracker?.latestAttempt?.outcome).toBe("instance_only");
  expect(tracker?.nextCheckAt).toBe(Date.now() + 120_000);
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
  const owner = asWallet(t, OWNER);
  const beforeRefresh = await owner.query(api.contract_ops.query.listByProject, {
    projectId: target.projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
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
  await owner.mutation(api.playground_projects.mutations.removeMember, {
    projectId: target.projectId,
    membershipId,
  });
  releaseReading?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  expect(await pending).toEqual({ status: "stale" });
  expect(
    await owner.query(api.contract_ops.query.listByProject, {
      projectId: target.projectId,
      paginationOpts: { numItems: 10, cursor: null },
    }),
  ).toEqual(beforeRefresh);
  expect(beforeRefresh.page[0]?.trackerId).toBe(trackerId);
});

test("manual completion applies the warning policy saved while its read is in flight", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const owner = asWallet(t, OWNER);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 40,
  });
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await owner.action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");

  await vi.advanceTimersByTimeAsync(30_001);
  let releaseReading: ((result: TestnetContractOpsTtlResult) => void) | undefined;
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(
    new Promise((resolve) => {
      releaseReading = resolve;
    }),
  );
  const pending = owner.action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(2));
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 20,
  });
  const pendingPolicy = await owner.query(api.contract_ops.query.listByProject, {
    projectId: target.projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(pendingPolicy.page[0]?.warningEvaluationPending).toBe(true);
  expect(pendingPolicy.page[0]?.warnings).toEqual({});
  const instance = { ...OBSERVATION, liveUntilLedgerSeq: 210, observedAt: Date.now() };
  const code = { ...OBSERVATION, liveUntilLedgerSeq: 230, observedAt: Date.now() };
  releaseReading?.({ ok: true, outcome: "success", instance, code });

  expect(await pending).toEqual({ status: "refreshed", trackerId: started.trackerId });
  const page = await owner.query(api.contract_ops.query.listByProject, {
    projectId: target.projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(page.page[0]?.warningEvaluationPending).toBe(false);
  expect(page.page[0]?.warnings.instance).toMatchObject({ state: "active" });
  expect(page.page[0]?.warnings.code).toBeUndefined();
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.warningEvaluation?.policyRevision).toBe(2);
  expect(tracker?.warningEvaluation?.instance?.firstLowAt).toBe(Date.now());
  expect(tracker?.warningEvaluation?.code).toMatchObject({
    policyRevision: 1,
    state: "active",
  });
});

test("scheduled completion applies the warning policy saved while its read is in flight", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const owner = asWallet(t, OWNER);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 40,
  });
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await owner.action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  await t.run((ctx) => ctx.db.patch(started.trackerId, { nextCheckAt: Date.now() - 1 }));

  let releaseReading: ((result: TestnetContractOpsTtlResult) => void) | undefined;
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(
    new Promise((resolve) => {
      releaseReading = resolve;
    }),
  );
  const pending = t.action(internal.contract_ops.action.runScheduledChecks, {});
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(2));
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 20,
  });
  const pendingPolicy = await owner.query(api.contract_ops.query.listByProject, {
    projectId: target.projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(pendingPolicy.page[0]?.warningEvaluationPending).toBe(true);
  expect(pendingPolicy.page[0]?.warnings).toEqual({});
  const instance = { ...OBSERVATION, liveUntilLedgerSeq: 210, observedAt: Date.now() };
  const code = { ...OBSERVATION, liveUntilLedgerSeq: 230, observedAt: Date.now() };
  releaseReading?.({ ok: true, outcome: "success", instance, code });

  await expect(pending).resolves.toMatchObject({ selected: 1, completed: 1, skipped: 0 });
  const page = await owner.query(api.contract_ops.query.listByProject, {
    projectId: target.projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(page.page[0]?.warningEvaluationPending).toBe(false);
  expect(page.page[0]?.warnings.instance).toMatchObject({ state: "active" });
  expect(page.page[0]?.warnings.code).toBeUndefined();
});

test("partial reads and WASM hash changes preserve the historical code warning", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const owner = asWallet(t, OWNER);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 40,
  });
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await owner.action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");

  await vi.advanceTimersByTimeAsync(30_001);
  const changedInstance = {
    ...OBSERVATION,
    observedLedger: 220,
    liveUntilLedgerSeq: 240,
    observedAt: Date.now(),
    wasmHash: "b".repeat(64),
  };
  const staleCode = { ...OBSERVATION, observedLedger: 220, liveUntilLedgerSeq: 240 };
  setReading({ ok: true, outcome: "success", instance: changedInstance, code: staleCode });
  await owner.action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });

  let tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.latestAttempt?.outcome).toBe("instance_only");
  expect(tracker?.lastGoodInstance).toEqual({
    liveUntilLedgerSeq: changedInstance.liveUntilLedgerSeq,
    observedLedger: changedInstance.observedLedger,
    observedAt: changedInstance.observedAt,
    wasmHash: changedInstance.wasmHash,
  });
  expect(tracker?.lastGoodCode).toEqual(STORED_OBSERVATION);
  expect(tracker?.warningEvaluation?.instance?.state).toBe("active");
  expect(tracker?.warningEvaluation?.code).toMatchObject({
    state: "suspended",
    firstLowAt: OBSERVATION.observedAt,
  });

  await vi.advanceTimersByTimeAsync(30_001);
  const matchingCode = { ...changedInstance, observedAt: Date.now() };
  setReading({ ok: true, outcome: "success", instance: matchingCode, code: matchingCode });
  await owner.action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.warningEvaluation?.code).toMatchObject({
    state: "active",
    firstLowAt: OBSERVATION.observedAt,
    lastLowAt: matchingCode.observedAt,
  });
});

test("an expired manual read cannot overwrite a scheduled recovery", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const owner = asWallet(t, OWNER);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 40,
  });
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await owner.action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  await vi.advanceTimersByTimeAsync(30_001);
  await t.run((ctx) => ctx.db.patch(started.trackerId, { nextCheckAt: Date.now() - 1 }));

  let releaseManual: ((result: TestnetContractOpsTtlResult) => void) | undefined;
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(
    new Promise((resolve) => {
      releaseManual = resolve;
    }),
  );
  const manual = owner.action(api.contract_ops.action.refresh, {
    projectId: target.projectId,
    trackerId: started.trackerId,
  });
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(2));
  await vi.advanceTimersByTimeAsync(20_001);
  const healthy = { ...OBSERVATION, liveUntilLedgerSeq: 300, observedAt: Date.now() };
  setReading({ ok: true, outcome: "success", instance: healthy, code: healthy });
  await expect(
    t.action(internal.contract_ops.action.runScheduledChecks, {}),
  ).resolves.toMatchObject({
    completed: 1,
  });
  releaseManual?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  expect(await manual).toEqual({ status: "stale" });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.lastGoodInstance?.liveUntilLedgerSeq).toBe(300);
  expect(tracker?.lastGoodCode?.liveUntilLedgerSeq).toBe(300);
  expect(tracker?.warningEvaluation?.instance?.state).toBe("resolved");
  expect(tracker?.warningEvaluation?.code?.state).toBe("resolved");
});

test("link loss during a scheduled read hides warnings and preserves observations", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const owner = asWallet(t, OWNER);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 40,
  });
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await owner.action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  await t.run((ctx) => ctx.db.patch(started.trackerId, { nextCheckAt: Date.now() - 1 }));

  let releaseReading: ((result: TestnetContractOpsTtlResult) => void) | undefined;
  vi.mocked(readTestnetContractOpsTtl).mockReturnValueOnce(
    new Promise((resolve) => {
      releaseReading = resolve;
    }),
  );
  const pending = t.action(internal.contract_ops.action.runScheduledChecks, {});
  await vi.waitFor(() => expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(2));
  await t.run((ctx) => ctx.db.delete("projectContracts", target.projectContractId));
  releaseReading?.({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });

  await expect(pending).resolves.toMatchObject({ selected: 1, skipped: 1, completed: 0 });
  const tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.lastGoodInstance).toEqual(STORED_OBSERVATION);
  expect(tracker?.lastGoodCode).toEqual(STORED_OBSERVATION);
  expect(tracker?.warningEvaluation?.instance?.state).toBe("active");
  const page = await owner.query(api.contract_ops.query.listByProject, {
    projectId: target.projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  expect(page.page[0]?.linkEligible).toBe(false);
  expect(page.page[0]?.warnings).toEqual({});
});

test("scheduled unavailable retries suspend warnings and recovery resumes their identity", async () => {
  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  vi.useFakeTimers();
  vi.setSystemTime(OBSERVATION.observedAt);
  const owner = asWallet(t, OWNER);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 40,
  });
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  const started = await owner.action(api.contract_ops.action.startTracking, target);
  if (started.status !== "tracked") throw new Error("Tracking did not complete");
  await t.run((ctx) => ctx.db.patch(started.trackerId, { nextCheckAt: Date.now() - 1 }));

  setReading({ ok: false, reason: "timeout" });
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  let tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.warningEvaluation?.instance?.state).toBe("suspended");
  expect(tracker?.warningEvaluation?.code?.state).toBe("suspended");
  expect(tracker?.lastGoodInstance).toEqual(STORED_OBSERVATION);
  expect(tracker?.lastGoodCode).toEqual(STORED_OBSERVATION);
  expect(tracker?.consecutiveUnavailable).toBe(1);
  await vi.advanceTimersByTimeAsync(119_999);
  setReading({ ok: true, outcome: "success", instance: OBSERVATION, code: OBSERVATION });
  await expect(
    t.action(internal.contract_ops.action.runScheduledChecks, {}),
  ).resolves.toMatchObject({
    selected: 0,
  });
  expect(readTestnetContractOpsTtl).toHaveBeenCalledTimes(2);

  await vi.advanceTimersByTimeAsync(1);
  setReading({ ok: false, reason: "timeout" });
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.consecutiveUnavailable).toBe(2);
  expect(tracker?.nextCheckAt).toBe(Date.now() + 240_000);
  expect(tracker?.lastGoodCode).toEqual(STORED_OBSERVATION);

  await vi.advanceTimersByTimeAsync(240_000);
  const recovered = { ...OBSERVATION, observedAt: Date.now() };
  setReading({ ok: true, outcome: "success", instance: recovered, code: recovered });
  await expect(
    t.action(internal.contract_ops.action.runScheduledChecks, {}),
  ).resolves.toMatchObject({
    completed: 1,
  });
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.consecutiveUnavailable).toBe(0);
  expect(tracker?.nextCheckAt).toBe(Date.now() + 120_000);
  for (const entry of [tracker?.warningEvaluation?.instance, tracker?.warningEvaluation?.code]) {
    expect(entry).toMatchObject({ state: "active", firstLowAt: OBSERVATION.observedAt });
    expect(entry?.lastLowAt).toBe(recovered.observedAt);
  }
});
