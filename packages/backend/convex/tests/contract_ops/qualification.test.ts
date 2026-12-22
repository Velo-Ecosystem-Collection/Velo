/// <reference types="vite/client" />

import { deriveContractInstanceKey } from "@repo/stellar/contract-ops-ledger-keys";
import { Address, Networks, StrKey, xdr } from "@stellar/stellar-sdk";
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
  let holdPairedRead = false;
  let releasePairedRead: (() => void) | undefined;
  let pairedReadStarted!: () => void;
  const pairedReadStartedPromise = new Promise<void>((resolve) => {
    pairedReadStarted = resolve;
  });
  const requests: string[] = [];

  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    requests.push(request.method);

    if (reading === "unavailable") return response({ error: "test outage" }, 503);
    if (request.method === "getNetwork") {
      return jsonRpc({ passphrase: Networks.TESTNET });
    }
    if (request.method !== "getLedgerEntries") {
      throw new Error(`Unexpected RPC method ${request.method}`);
    }

    const keysRead = requests.filter((method) => method === "getLedgerEntries").length;
    if (keysRead % 2 === 1) {
      return jsonRpc({ latestLedger: ledger, entries: [instanceRow(ledger + 20)] });
    }

    if (holdPairedRead) {
      pairedReadStarted();
      await new Promise<void>((resolve) => {
        releasePairedRead = resolve;
      });
    }
    ledger += 1;
    const liveUntilLedgerSeq = ledger + (reading === "low" ? 20 : 100);
    return jsonRpc({
      latestLedger: ledger,
      entries: [instanceRow(liveUntilLedgerSeq), codeRow(liveUntilLedgerSeq)],
    });
  }) as typeof fetch;

  return {
    fetcher,
    pairedReadStarted: pairedReadStartedPromise,
    setReading(value: Reading) {
      reading = value;
    },
    holdNextPairedRead() {
      holdPairedRead = true;
    },
    releaseHeldPairedRead() {
      holdPairedRead = false;
      releasePairedRead?.();
    },
    requests,
  };
}

async function trackerProjection(t: ReturnType<typeof convexTest>, projectId: Id<"projects">) {
  return await asWallet(t).query(api.contract_ops.query.listByProject, {
    projectId,
    paginationOpts: { numItems: 10, cursor: null },
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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
