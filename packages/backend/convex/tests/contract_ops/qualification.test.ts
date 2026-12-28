/// <reference types="vite/client" />

import {
  deriveContractCodeKey,
  deriveContractInstanceKey,
} from "@repo/stellar/contract-ops-ledger-keys";
import {
  Address,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  xdr,
} from "@stellar/stellar-sdk";
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";

import type { Id } from "../../_generated/dataModel";

import { api, internal } from "../../_generated/api";
import {
  CONTRACT_OPS_FRESHNESS_MS,
  getContractOpsObservationStatus,
} from "../../contract_ops/observations";
import schema from "../../schema";

const modules = import.meta.glob("../../**/*.ts");
const OWNER = "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR";
const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 1));
const WASM_HASH = Buffer.alloc(32, 2);
const INSTANCE_KEY = deriveContractInstanceKey(CONTRACT_ID);
const CODE_KEY = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: WASM_HASH }));
const OTHER_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 3));
const OTHER_INSTANCE_KEY = deriveContractInstanceKey(OTHER_CONTRACT_ID);
const OTHER_CODE_KEY = deriveContractCodeKey(Buffer.alloc(32, 4).toString("hex"));
const OWNER_KEYPAIR = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
const INITIAL_TIME = Date.UTC(2026, 11, 22, 0, 0, 0);

type Reading = "low" | "healthy" | "unavailable";

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function jsonRpc(result: unknown): Response {
  return response({ jsonrpc: "2.0", id: 1, result });
}

function instanceRow(liveUntilLedgerSeq: number) {
  const data = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(CONTRACT_ID).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(WASM_HASH),
          storage: null,
        }),
      ),
    }),
  );
  return {
    key: INSTANCE_KEY.toXDR("base64"),
    xdr: data.toXDR("base64"),
    liveUntilLedgerSeq,
  };
}

function codeRow(liveUntilLedgerSeq: number) {
  const data = xdr.LedgerEntryData.contractCode(
    new xdr.ContractCodeEntry({
      ext: new xdr.ContractCodeEntryExt(0),
      hash: WASM_HASH,
      code: Buffer.from([0]),
    }),
  );
  return {
    key: CODE_KEY.toXDR("base64"),
    xdr: data.toXDR("base64"),
    liveUntilLedgerSeq,
  };
}

function foreignInstanceRow(liveUntilLedgerSeq: number) {
  const data = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(OTHER_CONTRACT_ID).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(WASM_HASH),
          storage: null,
        }),
      ),
    }),
  );
  return {
    key: OTHER_INSTANCE_KEY.toXDR("base64"),
    xdr: data.toXDR("base64"),
    liveUntilLedgerSeq,
  };
}

function foreignCodeRow(liveUntilLedgerSeq: number) {
  const data = xdr.LedgerEntryData.contractCode(
    new xdr.ContractCodeEntry({
      ext: new xdr.ContractCodeEntryExt(0),
      hash: Buffer.alloc(32, 4),
      code: Buffer.from([1]),
    }),
  );
  return {
    key: OTHER_CODE_KEY.toXDR("base64"),
    xdr: data.toXDR("base64"),
    liveUntilLedgerSeq,
  };
}

function accountRow() {
  const key = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: OWNER_KEYPAIR.xdrAccountId() }),
  );
  const entry = new xdr.AccountEntry({
    accountId: key.account().accountId(),
    balance: xdr.Int64.fromString("10000000"),
    seqNum: xdr.Int64.fromString("0"),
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

function archivalRow() {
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

function asWallet(t: ReturnType<typeof convexTest>) {
  return t.withIdentity({
    subject: OWNER,
    issuer: "http://localhost:3000",
    tokenIdentifier: `http://localhost:3000|${OWNER}`,
  });
}

async function createTarget(t: ReturnType<typeof convexTest>) {
  const projectId = await t.run(async (ctx) =>
    ctx.db.insert("projects", {
      name: "ContractOps qualification",
      slug: `contractops-qualification-${crypto.randomUUID()}`,
      description: "Deterministic outage qualification fixture",
      metadataJson: "{}",
      metadataHash: "0".repeat(64),
      ownerAddress: OWNER,
      status: "draft",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  const projectContractId = await t.run(async (ctx) =>
    ctx.db.insert("projectContracts", {
      projectId,
      ownerAddress: OWNER,
      registryProjectId: 1,
      contractId: CONTRACT_ID,
      status: "active",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  return { projectId, projectContractId };
}

function createTransport() {
  let reading: Reading = "low";
  let ledger = 100;
  let instanceLiveUntilLedgerSeq: number | undefined;
  let codeLiveUntilLedgerSeq: number | undefined;
  let wrongEntryKey: "instance" | "code" | undefined;
  let fixedLedger: number | undefined;
  let failNextNetworkCheck = false;
  let failAfterReceipt = false;
  let wrongEntryKeyAfterReceipt: "instance" | "code" | undefined;
  let ttlAfterReceipt: { instance?: number; code?: number; ledger?: number } | undefined;
  let submittedEnvelopeXdr: string | undefined;
  let submittedHash: string | undefined;
  let sendCount = 0;
  let lookupCount = 0;
  let holdPairedRead = false;
  let releasePairedRead: (() => void) | undefined;
  let pairedReadStarted!: () => void;
  const pairedReadStartedPromise = new Promise<void>((resolve) => {
    pairedReadStarted = resolve;
  });
  const requests: string[] = [];

  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as {
      method: string;
      params?: { keys?: string[]; transaction?: string; hash?: string };
    };
    requests.push(request.method);

    if (request.method === "getNetwork") {
      if (reading === "unavailable" || failNextNetworkCheck) {
        failNextNetworkCheck = false;
        return response({ error: "test outage" }, 503);
      }
      return jsonRpc({ passphrase: Networks.TESTNET });
    }
    if (request.method === "getLedgerEntries") {
      if (reading === "unavailable") return response({ error: "test outage" }, 503);
      const keys = request.params?.keys ?? [];
      const account = accountRow();
      const archival = archivalRow();
      const currentLedger = fixedLedger ?? ledger;
      if (keys.includes(account.key) && keys.includes(archival.key)) {
        return jsonRpc({ latestLedger: currentLedger, entries: [account, archival] });
      }
      if (keys.length === 1 && keys[0] === account.key) {
        return jsonRpc({ latestLedger: currentLedger, entries: [account] });
      }

      const defaultLifetime = reading === "low" ? 20 : 100;
      const instanceTtl = instanceLiveUntilLedgerSeq ?? currentLedger + defaultLifetime;
      const codeTtl = codeLiveUntilLedgerSeq ?? currentLedger + defaultLifetime;
      if (keys.length === 1 && keys[0] === INSTANCE_KEY.toXDR("base64")) {
        const instance =
          wrongEntryKey === "instance" ? foreignInstanceRow(instanceTtl) : instanceRow(instanceTtl);
        return jsonRpc({ latestLedger: currentLedger, entries: [instance] });
      }
      if (keys.length === 2) {
        if (holdPairedRead) {
          pairedReadStarted();
          await new Promise<void>((resolve) => {
            releasePairedRead = resolve;
          });
        }
        if (fixedLedger === undefined) ledger += 1;
        const pairedLedger = fixedLedger ?? ledger;
        const instance =
          wrongEntryKey === "instance" ? foreignInstanceRow(instanceTtl) : instanceRow(instanceTtl);
        const code = wrongEntryKey === "code" ? foreignCodeRow(codeTtl) : codeRow(codeTtl);
        return jsonRpc({
          latestLedger: pairedLedger,
          entries: [instance, code],
        });
      }
      throw new Error(`Unexpected ledger key request with ${keys.length} keys`);
    }

    if (request.method === "simulateTransaction" && request.params?.transaction) {
      const envelope = xdr.TransactionEnvelope.fromXDR(request.params.transaction, "base64");
      if (envelope.switch().name !== "envelopeTypeTx") throw new Error("Unexpected envelope");
      const footprint = envelope.v1().tx().ext().sorobanData().resources().footprint();
      const transactionData = new SorobanDataBuilder()
        .setFootprint(footprint.readOnly(), footprint.readWrite())
        .setResourceFee(12_345)
        .build();
      return jsonRpc({
        latestLedger: 206,
        transactionData: transactionData.toXDR("base64"),
        minResourceFee: "12345",
      });
    }

    if (request.method === "sendTransaction" && request.params?.transaction) {
      sendCount += 1;
      submittedEnvelopeXdr = request.params.transaction;
      const transaction = new Transaction(request.params.transaction, Networks.TESTNET);
      submittedHash = transaction.hash().toString("hex");
      return jsonRpc({ status: "PENDING", hash: submittedHash, latestLedger: 210 });
    }

    if (request.method === "getTransaction" && request.params?.hash) {
      lookupCount += 1;
      if (request.params.hash !== submittedHash || !submittedEnvelopeXdr) {
        throw new Error("Receipt lookup did not use the submitted hash");
      }
      if (ttlAfterReceipt?.instance !== undefined) {
        instanceLiveUntilLedgerSeq = ttlAfterReceipt.instance;
      }
      if (ttlAfterReceipt?.code !== undefined) {
        codeLiveUntilLedgerSeq = ttlAfterReceipt.code;
      }
      wrongEntryKey = wrongEntryKeyAfterReceipt;
      if (ttlAfterReceipt?.ledger !== undefined) {
        fixedLedger = ttlAfterReceipt.ledger;
        ledger = ttlAfterReceipt.ledger;
      } else {
        fixedLedger = undefined;
        ledger = 210;
      }
      if (failAfterReceipt) failNextNetworkCheck = true;
      return jsonRpc({
        status: "SUCCESS",
        txHash: submittedHash,
        oldestLedger: 1,
        latestLedger: 210,
        ledger: 210,
        feeBump: false,
        envelopeXdr: submittedEnvelopeXdr,
        resultXdr: new xdr.TransactionResult({
          feeCharged: xdr.Int64.fromString("100"),
          result: xdr.TransactionResultResult.txSuccess([]),
          ext: new xdr.TransactionResultExt(0),
        }).toXDR("base64"),
      });
    }

    throw new Error(`Unexpected RPC method ${request.method}`);
  }) as typeof fetch;

  return {
    fetcher,
    pairedReadStarted: pairedReadStartedPromise,
    setReading(value: Reading) {
      reading = value;
    },
    setEntryTtls(instance: number, code: number) {
      instanceLiveUntilLedgerSeq = instance;
      codeLiveUntilLedgerSeq = code;
    },
    setFixedLedger(value: number | undefined) {
      fixedLedger = value;
    },
    setTtlsAfterReceipt(values: { instance?: number; code?: number; ledger?: number }) {
      ttlAfterReceipt = values;
    },
    setWrongKeyAfterReceipt(entry: "instance" | "code") {
      wrongEntryKeyAfterReceipt = entry;
    },
    failVerificationAfterReceipt() {
      failAfterReceipt = true;
    },
    holdNextPairedRead() {
      holdPairedRead = true;
    },
    releaseHeldPairedRead() {
      holdPairedRead = false;
      releasePairedRead?.();
    },
    requests,
    sendCount: () => sendCount,
    lookupCount: () => lookupCount,
  };
}

async function trackerProjection(t: ReturnType<typeof convexTest>, projectId: Id<"projects">) {
  return await asWallet(t).query(api.contract_ops.query.listByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
}

async function preparedExtension(entryKind: "instance" | "code") {
  vi.useFakeTimers();
  vi.setSystemTime(INITIAL_TIME);
  vi.stubEnv("STELLAR_RPC_URL", "https://contractops-qualification.example/rpc");
  const transport = createTransport();
  vi.stubGlobal("fetch", transport.fetcher);

  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const owner = asWallet(t);
  expect(OWNER_KEYPAIR.publicKey()).toBe(OWNER);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 1_200,
  });
  transport.setEntryTtls(1_200, 1_200);

  const tracking = await owner.action(api.contract_ops.action.startTracking, target);
  if (tracking.status !== "tracked") throw new Error("Tracking did not complete");
  const preparation = await owner.action(api.contract_ops.action.prepareExtension, {
    projectId: target.projectId,
    trackerId: tracking.trackerId,
    contractId: CONTRACT_ID,
    sourceAddress: OWNER,
    network: "testnet",
    entryKind,
    extendTo: 1_500,
  });
  if (preparation.status !== "prepared") throw new Error("Extension was not prepared");

  const unsigned = new Transaction(preparation.unsignedXdr, Networks.TESTNET);
  const footprint = unsigned.toEnvelope().v1().tx().ext().sorobanData().resources().footprint();
  const expectedKey =
    entryKind === "instance" ? INSTANCE_KEY.toXDR("base64") : CODE_KEY.toXDR("base64");
  expect(footprint.readOnly().map((key) => key.toXDR("base64"))).toEqual([expectedKey]);
  expect(footprint.readWrite()).toEqual([]);

  const signed = new Transaction(preparation.unsignedXdr, Networks.TESTNET);
  signed.sign(OWNER_KEYPAIR);
  transport.setFixedLedger(207);

  return {
    t,
    target,
    trackerId: tracking.trackerId,
    preparation,
    transport,
    signedXdr: signed.toXDR(),
  };
}

async function submitPreparedExtension(fixture: Awaited<ReturnType<typeof preparedExtension>>) {
  return await asWallet(fixture.t).action(api.contract_ops.action.submitExtension, {
    projectId: fixture.target.projectId,
    preparationId: fixture.preparation.preparationId,
    signedXdr: fixture.signedXdr,
  });
}

async function receiptProjection(t: ReturnType<typeof convexTest>, projectId: Id<"projects">) {
  return await asWallet(t).query(api.contract_ops.query.listExtensionReceiptsByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.each(["instance", "code"] as const)(
  "qualifies a confirmed %s receipt against its selected post-inclusion TTL and warning",
  async (entryKind) => {
    const fixture = await preparedExtension(entryKind);
    fixture.transport.setTtlsAfterReceipt(
      entryKind === "instance" ? { instance: 2_200 } : { code: 2_200 },
    );

    const result = await submitPreparedExtension(fixture);
    expect(result).toMatchObject({
      status: "confirmed",
      transactionHash: fixture.preparation.preparedHash,
      inclusionLedger: 210,
      verifiedObservation: {
        liveUntilLedgerSeq: 2_200,
        observedLedger: 211,
        wasmHash: WASM_HASH.toString("hex"),
      },
    });
    const tracker = await fixture.t.run((ctx) =>
      ctx.db.get("contractOpsTrackers", fixture.trackerId),
    );
    expect(
      entryKind === "instance" ? tracker?.lastGoodInstance : tracker?.lastGoodCode,
    ).toMatchObject({ liveUntilLedgerSeq: 2_200, observedLedger: 211 });
    expect(
      entryKind === "instance" ? tracker?.lastGoodCode : tracker?.lastGoodInstance,
    ).toMatchObject({ liveUntilLedgerSeq: 1_200 });
    expect(tracker?.warningEvaluation?.[entryKind]?.state).toBe("resolved");
    expect(
      tracker?.warningEvaluation?.[entryKind === "instance" ? "code" : "instance"]?.state,
    ).toBe("active");

    const page = await receiptProjection(fixture.t, fixture.target.projectId);
    expect(page.page).toHaveLength(1);
    expect(page.page[0]).toMatchObject({
      entryKind,
      status: "confirmed",
      transactionHash: fixture.preparation.preparedHash,
      inclusionLedger: 210,
      baseline: { liveUntilLedgerSeq: 1_200 },
      verifiedObservation: { liveUntilLedgerSeq: 2_200, observedLedger: 211 },
    });
    expect(page.page[0]).not.toHaveProperty("ledgerKeyXdr");
    expect(page.page[0]).not.toHaveProperty("signedXdr");
    expect(fixture.transport.sendCount()).toBe(1);
    expect(fixture.transport.lookupCount()).toBe(1);
  },
);

test.each(["instance", "code"] as const)(
  "rejects a higher TTL returned under the wrong %s ledger key",
  async (entryKind) => {
    const fixture = await preparedExtension(entryKind);
    fixture.transport.setTtlsAfterReceipt(
      entryKind === "instance" ? { instance: 2_200 } : { code: 2_200 },
    );
    fixture.transport.setWrongKeyAfterReceipt(entryKind);

    const result = await submitPreparedExtension(fixture);
    expect(result).toEqual({
      status: "confirmed",
      transactionHash: fixture.preparation.preparedHash,
      inclusionLedger: 210,
    });
    const tracker = await fixture.t.run((ctx) =>
      ctx.db.get("contractOpsTrackers", fixture.trackerId),
    );
    expect(
      entryKind === "instance" ? tracker?.lastGoodInstance : tracker?.lastGoodCode,
    ).toMatchObject({ liveUntilLedgerSeq: 1_200 });
    expect(tracker?.warningEvaluation?.[entryKind]?.state).toBe("active");
    expect(
      (await receiptProjection(fixture.t, fixture.target.projectId)).page[0],
    ).not.toHaveProperty("verifiedObservation");
  },
);

test("does not accept an unchanged selected TTL when only the other entry increases", async () => {
  const fixture = await preparedExtension("instance");
  fixture.transport.setTtlsAfterReceipt({ code: 2_200 });

  expect(await submitPreparedExtension(fixture)).toEqual({
    status: "confirmed",
    transactionHash: fixture.preparation.preparedHash,
    inclusionLedger: 210,
  });
  const tracker = await fixture.t.run((ctx) =>
    ctx.db.get("contractOpsTrackers", fixture.trackerId),
  );
  expect(tracker?.lastGoodInstance?.liveUntilLedgerSeq).toBe(1_200);
  expect(tracker?.lastGoodCode?.liveUntilLedgerSeq).toBe(1_200);
  expect(tracker?.warningEvaluation?.instance?.state).toBe("active");
  expect(fixture.transport.sendCount()).toBe(1);
});

test("keeps a higher TTL unverified when the paired read predates receipt inclusion", async () => {
  const fixture = await preparedExtension("instance");
  fixture.transport.setTtlsAfterReceipt({ instance: 2_200, ledger: 209 });

  expect(await submitPreparedExtension(fixture)).toEqual({
    status: "confirmed",
    transactionHash: fixture.preparation.preparedHash,
    inclusionLedger: 210,
  });
  const tracker = await fixture.t.run((ctx) =>
    ctx.db.get("contractOpsTrackers", fixture.trackerId),
  );
  expect(tracker?.lastGoodInstance?.liveUntilLedgerSeq).toBe(1_200);
  expect((await receiptProjection(fixture.t, fixture.target.projectId)).page[0]).not.toHaveProperty(
    "verifiedObservation",
  );
});

test("recovers verified TTL evidence after an outage without another send or receipt lookup", async () => {
  const fixture = await preparedExtension("instance");
  fixture.transport.setTtlsAfterReceipt({ instance: 2_200 });
  fixture.transport.failVerificationAfterReceipt();

  const initial = await submitPreparedExtension(fixture);
  expect(initial).toEqual({
    status: "confirmed",
    transactionHash: fixture.preparation.preparedHash,
    inclusionLedger: 210,
  });
  const recovered = await asWallet(fixture.t).action(api.contract_ops.action.reconcileExtension, {
    projectId: fixture.target.projectId,
    preparationId: fixture.preparation.preparationId,
  });
  expect(recovered).toMatchObject({
    status: "confirmed",
    transactionHash: fixture.preparation.preparedHash,
    inclusionLedger: 210,
    verifiedObservation: { liveUntilLedgerSeq: 2_200, observedLedger: 211 },
  });
  expect(fixture.transport.sendCount()).toBe(1);
  expect(fixture.transport.lookupCount()).toBe(1);

  const readCount = fixture.transport.requests.filter(
    (method) => method === "getLedgerEntries",
  ).length;
  await expect(
    asWallet(fixture.t).action(api.contract_ops.action.reconcileExtension, {
      projectId: fixture.target.projectId,
      preparationId: fixture.preparation.preparationId,
    }),
  ).resolves.toEqual(recovered);
  expect(fixture.transport.requests.filter((method) => method === "getLedgerEntries")).toHaveLength(
    readCount,
  );
  expect(fixture.transport.sendCount()).toBe(1);
  expect(fixture.transport.lookupCount()).toBe(1);
});

test("keeps recovery unverified when the saved selected ledger key no longer matches", async () => {
  const fixture = await preparedExtension("instance");
  fixture.transport.setTtlsAfterReceipt({ instance: 2_200 });
  fixture.transport.failVerificationAfterReceipt();
  await submitPreparedExtension(fixture);
  await fixture.t.run((ctx) =>
    ctx.db.patch(fixture.preparation.preparationId, {
      ledgerKeyXdr: OTHER_INSTANCE_KEY.toXDR("base64"),
    }),
  );

  expect(
    await asWallet(fixture.t).action(api.contract_ops.action.reconcileExtension, {
      projectId: fixture.target.projectId,
      preparationId: fixture.preparation.preparationId,
    }),
  ).toEqual({
    status: "confirmed",
    transactionHash: fixture.preparation.preparedHash,
    inclusionLedger: 210,
  });
  expect(fixture.transport.sendCount()).toBe(1);
  expect(fixture.transport.lookupCount()).toBe(1);
});

test("reevaluates the confirmed entry under the current warning threshold", async () => {
  const fixture = await preparedExtension("instance");
  fixture.transport.setTtlsAfterReceipt({ instance: 1_811 });
  fixture.transport.failVerificationAfterReceipt();
  await submitPreparedExtension(fixture);
  await asWallet(fixture.t).mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: fixture.target.projectId,
    thresholdLedgers: 1_600,
  });

  const recovered = await asWallet(fixture.t).action(api.contract_ops.action.reconcileExtension, {
    projectId: fixture.target.projectId,
    preparationId: fixture.preparation.preparationId,
  });
  expect(recovered).toMatchObject({
    status: "confirmed",
    inclusionLedger: 210,
    verifiedObservation: {
      liveUntilLedgerSeq: 1_811,
      observedLedger: 211,
      remainingLedgers: 1_600,
    },
  });
  const tracker = await fixture.t.run((ctx) =>
    ctx.db.get("contractOpsTrackers", fixture.trackerId),
  );
  expect(tracker?.warningEvaluation).toMatchObject({
    policyRevision: 2,
    instance: { policyRevision: 2, state: "active" },
  });
  expect(
    (await trackerProjection(fixture.t, fixture.target.projectId)).page[0]?.warnings.instance,
  ).toBeDefined();
});

test("scheduled outage recovery preserves warning identity and ages delayed readings", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(INITIAL_TIME);
  vi.stubEnv("STELLAR_RPC_URL", "https://contractops-qualification.example/rpc");
  const transport = createTransport();
  vi.stubGlobal("fetch", transport.fetcher);

  const t = convexTest(schema, modules);
  const target = await createTarget(t);
  const owner = asWallet(t);
  await owner.mutation(api.contract_ops.mutation.updateWarningSettings, {
    projectId: target.projectId,
    thresholdLedgers: 40,
  });

  const started = await owner.action(api.contract_ops.action.startTracking, target);
  expect(started.status).toBe("tracked");
  if (started.status !== "tracked") throw new Error("Tracking did not complete");

  await t.run((ctx) => ctx.db.patch(started.trackerId, { nextCheckAt: Date.now() }));
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  let tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  const firstLowAt = tracker?.warningEvaluation?.instance?.firstLowAt;
  expect(tracker?.warningEvaluation?.instance?.state).toBe("active");
  expect(tracker?.warningEvaluation?.code?.state).toBe("active");
  const firstLowLedger = tracker?.lastGoodInstance?.observedLedger;
  const firstLowObservedAt = tracker?.lastGoodInstance?.observedAt;
  let projection = await trackerProjection(t, target.projectId);
  expect(projection.page[0]?.warnings.instance).toBeDefined();
  expect(projection.page[0]?.warnings.code).toBeDefined();

  transport.setReading("unavailable");
  await t.run((ctx) => ctx.db.patch(started.trackerId, { nextCheckAt: Date.now() }));
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.warningEvaluation?.instance).toMatchObject({
    state: "suspended",
    firstLowAt,
  });
  expect(tracker?.warningEvaluation?.code).toMatchObject({ state: "suspended", firstLowAt });
  expect(tracker?.lastGoodInstance?.observedLedger).toBe(firstLowLedger);
  expect(tracker?.lastGoodInstance?.observedAt).toBe(firstLowObservedAt);
  expect(tracker?.lastGoodCode?.observedLedger).toBe(firstLowLedger);
  expect(tracker?.lastGoodCode?.observedAt).toBe(firstLowObservedAt);
  projection = await trackerProjection(t, target.projectId);
  expect(projection.page[0]?.warnings).toEqual({});
  expect(
    getContractOpsObservationStatus(
      "instance",
      projection.page[0]?.lastGoodInstance,
      projection.page[0]?.latestAttempt?.outcome,
      Date.now(),
      40,
    ),
  ).toBe("unknown");

  transport.setReading("low");
  await vi.advanceTimersByTimeAsync(120_000);
  await t.action(internal.contract_ops.action.runScheduledChecks, {});
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  const recoveryObservedAt = tracker?.lastGoodInstance?.observedAt;
  expect(tracker?.warningEvaluation?.instance).toMatchObject({
    state: "active",
    firstLowAt,
    lastLowAt: recoveryObservedAt,
  });
  expect(tracker?.warningEvaluation?.code).toMatchObject({
    state: "active",
    firstLowAt,
    lastLowAt: recoveryObservedAt,
  });
  projection = await trackerProjection(t, target.projectId);
  expect(projection.page[0]?.warnings.instance).toBeDefined();
  expect(projection.page[0]?.warnings.code).toBeDefined();

  if (recoveryObservedAt === undefined) throw new Error("Recovery sample was not stored");
  await t.run((ctx) =>
    ctx.db.patch(started.trackerId, {
      nextCheckAt: recoveryObservedAt + CONTRACT_OPS_FRESHNESS_MS - 1,
    }),
  );
  await vi.advanceTimersByTimeAsync(CONTRACT_OPS_FRESHNESS_MS - 1);
  transport.setReading("healthy");
  transport.holdNextPairedRead();
  const delayedCheck = t.action(internal.contract_ops.action.runScheduledChecks, {});
  await transport.pairedReadStarted;
  await vi.advanceTimersByTimeAsync(1);

  projection = await trackerProjection(t, target.projectId);
  const staleObservation = projection.page[0]?.lastGoodInstance;
  expect(
    getContractOpsObservationStatus(
      "instance",
      staleObservation,
      projection.page[0]?.latestAttempt?.outcome,
      Date.now(),
      40,
    ),
  ).toBe("stale");
  expect(Date.now()).toBe(recoveryObservedAt + CONTRACT_OPS_FRESHNESS_MS);
  expect(projection.page[0]?.warnings.instance?.currentUntil).toBe(Date.now());
  expect(projection.page[0]?.warnings.code?.currentUntil).toBe(Date.now());

  transport.releaseHeldPairedRead();
  await expect(delayedCheck).resolves.toMatchObject({ completed: 1 });
  tracker = await t.run((ctx) => ctx.db.get("contractOpsTrackers", started.trackerId));
  expect(tracker?.warningEvaluation?.instance?.state).toBe("resolved");
  expect(tracker?.warningEvaluation?.code?.state).toBe("resolved");
  projection = await trackerProjection(t, target.projectId);
  expect(projection.page[0]?.warnings).toEqual({});
  expect(
    getContractOpsObservationStatus(
      "instance",
      projection.page[0]?.lastGoodInstance,
      projection.page[0]?.latestAttempt?.outcome,
      Date.now(),
      40,
    ),
  ).toBe("live");
  expect(transport.requests).toContain("getNetwork");
});
