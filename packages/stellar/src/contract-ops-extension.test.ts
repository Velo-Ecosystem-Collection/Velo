import assert from "node:assert/strict";
import test from "node:test";

import {
  BASE_FEE,
  Keypair,
  Networks,
  SorobanDataBuilder,
  Transaction,
  xdr,
} from "@stellar/stellar-sdk";

import {
  buildTestnetContractOpsExtension,
  CONTRACT_OPS_EXTENSION_FRESHNESS_MS,
  simulateTestnetContractOpsExtension,
  type TestnetContractOpsExtensionTarget,
} from "./contract-ops-extension.ts";
import { deriveContractCodeKey, deriveContractInstanceKey } from "./contract-ops-ledger-keys.ts";
import { keypairForLabel } from "./test-fixtures.ts";
import { validateSignedTestnetContractOpsExtension } from "./transaction-envelope.ts";

const SOURCE_KEYPAIR = keypairForLabel("contract-ops-extension-source");
const SOURCE = SOURCE_KEYPAIR.publicKey();
const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const WASM_HASH = "ab".repeat(32);
const NOW = 1_800_000_000_000;
const OBSERVED_AT = NOW - 10_000;
const LATEST_LEDGER = 100_010;
const INSTANCE_KEY = deriveContractInstanceKey(CONTRACT_ID);
const CODE_KEY = deriveContractCodeKey(WASM_HASH);
const ACCOUNT_KEY = xdr.LedgerKey.account(
  new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(SOURCE).xdrAccountId() }),
);
const ARCHIVAL_KEY = xdr.LedgerKey.configSetting(
  new xdr.LedgerKeyConfigSetting({
    configSettingId: xdr.ConfigSettingId.configSettingStateArchival(),
  }),
);

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 });
}

function xdrRow(key: xdr.LedgerKey, data: xdr.LedgerEntryData) {
  return { key: key.toXDR("base64"), xdr: data.toXDR("base64") };
}

function accountRow(sequence = "9007199254740993") {
  const account = new xdr.AccountEntry({
    accountId: ACCOUNT_KEY.account().accountId(),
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
  return xdrRow(ACCOUNT_KEY, xdr.LedgerEntryData.account(account));
}

function archivalRow(maxEntryTtl = 200_000) {
  const settings = new xdr.StateArchivalSettings({
    maxEntryTtl,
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
  return xdrRow(
    ARCHIVAL_KEY,
    xdr.LedgerEntryData.configSetting(xdr.ConfigSettingEntry.configSettingStateArchival(settings)),
  );
}

function target(entryKind: "instance" | "code" = "instance"): TestnetContractOpsExtensionTarget {
  const key = entryKind === "instance" ? INSTANCE_KEY : CODE_KEY;
  return {
    status: "verified",
    network: "testnet",
    sourceAddress: SOURCE,
    contractId: CONTRACT_ID,
    entryKind,
    ledgerKeyXdr: key.toXDR("base64"),
    baseline: {
      liveUntilLedgerSeq: 200_000,
      observedLedger: 100_000,
      observedAt: OBSERVED_AT,
      remainingLedgers: 100_000,
      wasmHash: WASM_HASH,
    },
  };
}

function rpcFetch(options: {
  passphrase?: string;
  latestLedger?: number;
  entries?: readonly unknown[];
  requests?: string[];
  ledgerResponse?: () => Response;
}) {
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    options.requests?.push(request.method);
    if (request.method === "getNetwork") {
      return response({
        jsonrpc: "2.0",
        id: 1,
        result: { passphrase: options.passphrase ?? Networks.TESTNET },
      });
    }
    return (
      options.ledgerResponse?.() ??
      response({
        jsonrpc: "2.0",
        id: 1,
        result: {
          latestLedger: options.latestLedger ?? LATEST_LEDGER,
          entries: options.entries ?? [accountRow(), archivalRow()],
        },
      })
    );
  }) as typeof fetch;
  return fetcher;
}

function simulationData(
  key: xdr.LedgerKey = INSTANCE_KEY,
  resourceFee = 12_345,
  additionalReadOnly: xdr.LedgerKey[] = [],
  readWrite: xdr.LedgerKey[] = [],
) {
  return new SorobanDataBuilder()
    .setFootprint([key, ...additionalReadOnly], readWrite)
    .setResourceFee(resourceFee)
    .build();
}

function simulationFetch(options: {
  passphrase?: string;
  latestLedger?: number;
  simulationLedger?: number;
  minResourceFee?: string;
  transactionDataXdr?: string;
  restorePreamble?: unknown;
  simulationError?: string;
  requests?: string[];
  hangOnSimulation?: boolean;
}) {
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    options.requests?.push(request.method);
    if (request.method === "getNetwork") {
      return response({
        jsonrpc: "2.0",
        id: 1,
        result: { passphrase: options.passphrase ?? Networks.TESTNET },
      });
    }
    if (request.method === "getLedgerEntries") {
      return response({
        jsonrpc: "2.0",
        id: 1,
        result: {
          latestLedger: options.latestLedger ?? LATEST_LEDGER,
          entries: [accountRow(), archivalRow()],
        },
      });
    }
    if (options.hangOnSimulation) return new Promise<Response>(() => {});
    return response({
      jsonrpc: "2.0",
      id: 1,
      result: {
        latestLedger: options.simulationLedger ?? LATEST_LEDGER + 1,
        transactionData: options.transactionDataXdr ?? simulationData().toXDR("base64"),
        minResourceFee: options.minResourceFee ?? "12345",
        ...(options.restorePreamble === undefined
          ? {}
          : { restorePreamble: options.restorePreamble }),
        ...(options.simulationError === undefined ? {} : { error: options.simulationError }),
      },
    });
  }) as typeof fetch;
  return fetcher;
}

test("builds one unsigned instance extension with the verified read-only footprint", async () => {
  const requests: string[] = [];
  const result = await buildTestnetContractOpsExtension(target(), 100_001, {
    fetch: rpcFetch({ requests }),
    now: () => NOW,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(Object.keys(result).sort(), ["expiresAt", "ok", "unsignedXdr"]);
  assert.deepEqual(requests, ["getNetwork", "getLedgerEntries"]);

  const envelope = xdr.TransactionEnvelope.fromXDR(result.unsignedXdr, "base64").v1();
  const transaction = envelope.tx();
  assert.equal(
    transaction.sourceAccount().ed25519().toString("hex"),
    ACCOUNT_KEY.account().accountId().ed25519().toString("hex"),
  );
  assert.equal(transaction.seqNum().toString(), "9007199254740994");
  assert.equal(transaction.fee(), Number(BASE_FEE));
  assert.equal(transaction.cond().timeBounds().minTime().toString(), "0");
  assert.equal(
    transaction.cond().timeBounds().maxTime().toString(),
    Math.floor((OBSERVED_AT + CONTRACT_OPS_EXTENSION_FRESHNESS_MS) / 1_000).toString(),
  );
  assert.equal(envelope.signatures().length, 0);
  assert.equal(transaction.operations().length, 1);
  assert.equal(transaction.operations()[0]?.body().switch().name, "extendFootprintTtl");
  assert.equal(transaction.operations()[0]?.body().extendFootprintTtlOp().extendTo(), 100_001);

  const footprint = transaction.ext().sorobanData().resources().footprint();
  assert.equal(footprint.readOnly().length, 1);
  assert.equal(footprint.readOnly()[0]?.toXDR("base64"), INSTANCE_KEY.toXDR("base64"));
  assert.equal(footprint.readWrite().length, 0);
  assert.equal(result.expiresAt, Math.floor((OBSERVED_AT + 300_000) / 1_000) * 1_000);
});

test("builds the matching WASM code key and accepts the maximum valid TTL target", async () => {
  const result = await buildTestnetContractOpsExtension(target("code"), 199_999, {
    fetch: rpcFetch({ entries: [accountRow(), archivalRow(200_000)] }),
    now: () => NOW,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  const transaction = xdr.TransactionEnvelope.fromXDR(result.unsignedXdr, "base64").v1().tx();
  const footprint = transaction.ext().sorobanData().resources().footprint();
  assert.equal(footprint.readOnly()[0]?.toXDR("base64"), CODE_KEY.toXDR("base64"));
  assert.equal(transaction.operations()[0]?.body().extendFootprintTtlOp().extendTo(), 199_999);
});

test("rejects malformed targets and a TTL that does not increase the baseline before RPC", async () => {
  const requests: string[] = [];
  const fetch = rpcFetch({ requests });

  assert.deepEqual(
    await buildTestnetContractOpsExtension(
      { ...target(), ledgerKeyXdr: CODE_KEY.toXDR("base64") },
      100_001,
      {
        fetch,
        now: () => NOW,
      },
    ),
    { ok: false, reason: "invalid_target" },
  );
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_000, { fetch, now: () => NOW }),
    { ok: false, reason: "target_not_increased" },
  );
  assert.deepEqual(requests, []);
});

test("rejects stale or internally inconsistent baselines before RPC", async () => {
  const requests: string[] = [];
  const fetch = rpcFetch({ requests });
  const stale = {
    ...target(),
    baseline: { ...target().baseline, observedAt: NOW - CONTRACT_OPS_EXTENSION_FRESHNESS_MS },
  };
  const inconsistent = {
    ...target(),
    baseline: { ...target().baseline, remainingLedgers: 99_999 },
  };

  assert.deepEqual(
    await buildTestnetContractOpsExtension(stale, 100_001, { fetch, now: () => NOW }),
    { ok: false, reason: "stale_baseline" },
  );
  assert.deepEqual(
    await buildTestnetContractOpsExtension(inconsistent, 100_001, { fetch, now: () => NOW }),
    { ok: false, reason: "stale_baseline" },
  );
  assert.deepEqual(requests, []);
});

test("rejects a different network, missing entries, and an expired target", async () => {
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({ passphrase: Networks.PUBLIC }),
      now: () => NOW,
    }),
    { ok: false, reason: "wrong_network" },
  );
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({ entries: [accountRow()] }),
      now: () => NOW,
    }),
    { ok: false, reason: "invalid_ledger_entries" },
  );
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({ latestLedger: 200_000 }),
      now: () => NOW,
    }),
    { ok: false, reason: "entry_expired" },
  );
});

test("rejects archival limits and account rows that cannot safely build the transaction", async () => {
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({ entries: [accountRow(), archivalRow(100_001)] }),
      now: () => NOW,
    }),
    { ok: false, reason: "target_exceeds_network_limit" },
  );
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({ entries: [accountRow("9223372036854775807"), archivalRow()] }),
      now: () => NOW,
    }),
    { ok: false, reason: "invalid_sequence" },
  );
});

test("rejects malformed and duplicate ledger rows without building an envelope", async () => {
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({
        entries: [{ key: ACCOUNT_KEY.toXDR("base64"), xdr: "not-valid-xdr" }, archivalRow()],
      }),
      now: () => NOW,
    }),
    { ok: false, reason: "invalid_ledger_entries" },
  );
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({ entries: [accountRow(), accountRow(), archivalRow()] }),
      now: () => NOW,
    }),
    { ok: false, reason: "invalid_ledger_entries" },
  );
});

test("returns a sanitized RPC timeout when the ledger request does not complete", async () => {
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as { method: string };
    if (request.method === "getNetwork") {
      return response({
        jsonrpc: "2.0",
        id: 1,
        result: { passphrase: Networks.TESTNET },
      });
    }
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: fetcher,
      timeoutMs: 5,
      now: () => NOW,
    }),
    { ok: false, reason: "timeout" },
  );
});

test("rejects a latest-ledger regression and an expiry that elapses during the RPC read", async () => {
  assert.deepEqual(
    await buildTestnetContractOpsExtension(target(), 100_001, {
      fetch: rpcFetch({ latestLedger: 99_999 }),
      now: () => NOW,
    }),
    { ok: false, reason: "ledger_regression" },
  );

  let clockReads = 0;
  const observedAt = NOW - CONTRACT_OPS_EXTENSION_FRESHNESS_MS + 1_000;
  const almostExpired = {
    ...target(),
    baseline: { ...target().baseline, observedAt },
  };
  const result = await buildTestnetContractOpsExtension(almostExpired, 100_001, {
    fetch: rpcFetch({}),
    now: () => (clockReads++ === 0 ? NOW : NOW + 2_000),
  });
  assert.deepEqual(result, { ok: false, reason: "expired_during_build" });
});

test("simulates an instance extension and returns a fee-accurate unsigned review envelope", async () => {
  const requests: string[] = [];
  const result = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ requests }),
    now: () => NOW,
  });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(requests, [
    "getNetwork",
    "getLedgerEntries",
    "getNetwork",
    "simulateTransaction",
  ]);
  assert.equal(result.preparedHash.length, 64);
  assert.equal(
    new Transaction(result.unsignedXdr, Networks.TESTNET).hash().toString("hex"),
    result.preparedHash,
  );
  assert.equal(result.review.network, "testnet");
  assert.equal(result.review.contractId, CONTRACT_ID);
  assert.equal(result.review.entryKind, "instance");
  assert.equal(result.review.sourceAddress, SOURCE);
  assert.equal(result.review.extendTo, 100_001);
  assert.equal(result.review.simulationLedger, LATEST_LEDGER + 1);
  assert.equal(result.review.inclusionFeeStroops, Number(BASE_FEE));
  assert.equal(result.review.resourceFeeStroops, "12345");
  assert.equal(result.review.totalFeeStroops, 12_445);

  const envelope = xdr.TransactionEnvelope.fromXDR(result.unsignedXdr, "base64").v1();
  const transaction = envelope.tx();
  assert.equal(transaction.seqNum().toString(), "9007199254740994");
  assert.equal(transaction.fee(), 12_445);
  assert.equal(envelope.signatures().length, 0);
  assert.equal(transaction.operations().length, 1);
  assert.equal(transaction.operations()[0]?.body().switch().name, "extendFootprintTtl");
  assert.equal(
    transaction.ext().sorobanData().resources().footprint().readOnly()[0]?.toXDR("base64"),
    INSTANCE_KEY.toXDR("base64"),
  );
  assert.equal(transaction.ext().sorobanData().resources().footprint().readWrite().length, 0);
});

test("validates wallet-signed simulated envelopes for both selected entry kinds", async () => {
  for (const entryKind of ["instance", "code"] as const) {
    const key = entryKind === "instance" ? INSTANCE_KEY : CODE_KEY;
    const result = await simulateTestnetContractOpsExtension(target(entryKind), 100_001, {
      fetch: simulationFetch({ transactionDataXdr: simulationData(key).toXDR("base64") }),
      now: () => NOW,
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) continue;

    const signedTransaction = new Transaction(result.unsignedXdr, Networks.TESTNET);
    signedTransaction.sign(SOURCE_KEYPAIR);
    assert.deepEqual(
      validateSignedTestnetContractOpsExtension(signedTransaction.toXDR(), {
        sourceAddress: SOURCE,
        preparedHash: result.preparedHash,
      }),
      { transactionHash: result.preparedHash, sequence: signedTransaction.sequence },
    );
  }
});

test("simulates the verified WASM key and rejects a changed simulation footprint", async () => {
  const codeResult = await simulateTestnetContractOpsExtension(target("code"), 100_001, {
    fetch: simulationFetch({ transactionDataXdr: simulationData(CODE_KEY).toXDR("base64") }),
    now: () => NOW,
  });
  assert.equal(codeResult.ok, true, JSON.stringify(codeResult));
  if (codeResult.ok) {
    const tx = xdr.TransactionEnvelope.fromXDR(codeResult.unsignedXdr, "base64").v1().tx();
    assert.equal(
      tx.ext().sorobanData().resources().footprint().readOnly()[0]?.toXDR("base64"),
      CODE_KEY.toXDR("base64"),
    );
  }

  const altered = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ transactionDataXdr: simulationData(CODE_KEY).toXDR("base64") }),
    now: () => NOW,
  });
  assert.deepEqual(altered, { ok: false, reason: "invalid_simulation" });
});

test("rejects simulation errors, restoration requests, malformed XDR, and invalid or mismatched fees", async () => {
  const restore = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ restorePreamble: {} }),
    now: () => NOW,
  });
  assert.deepEqual(restore, { ok: false, reason: "invalid_simulation" });

  const failed = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ simulationError: "private provider details" }),
    now: () => NOW,
  });
  assert.deepEqual(failed, { ok: false, reason: "simulation_failed" });

  const malformed = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ transactionDataXdr: "invalid-xdr" }),
    now: () => NOW,
  });
  assert.deepEqual(malformed, { ok: false, reason: "invalid_simulation" });

  for (const minResourceFee of ["0", "01", "-1", "12345.0", "9223372036854775808"]) {
    const invalidFee = await simulateTestnetContractOpsExtension(target(), 100_001, {
      fetch: simulationFetch({ minResourceFee }),
      now: () => NOW,
    });
    assert.deepEqual(invalidFee, { ok: false, reason: "invalid_simulation_fee" });
  }

  const mismatchedFee = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ minResourceFee: "12346" }),
    now: () => NOW,
  });
  assert.deepEqual(mismatchedFee, { ok: false, reason: "invalid_simulation_fee" });

  const overflow = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({
      minResourceFee: "4294967196",
      transactionDataXdr: simulationData(INSTANCE_KEY, 4_294_967_196).toXDR("base64"),
    }),
    now: () => NOW,
  });
  assert.deepEqual(overflow, { ok: false, reason: "fee_overflow" });
});

test("rejects extra read-only keys and any read-write footprint in simulation data", async () => {
  const extraKey = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({
      transactionDataXdr: simulationData(INSTANCE_KEY, 12_345, [CODE_KEY]).toXDR("base64"),
    }),
    now: () => NOW,
  });
  assert.deepEqual(extraKey, { ok: false, reason: "invalid_simulation" });

  const readWriteKey = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({
      transactionDataXdr: simulationData(INSTANCE_KEY, 12_345, [], [CODE_KEY]).toXDR("base64"),
    }),
    now: () => NOW,
  });
  assert.deepEqual(readWriteKey, { ok: false, reason: "invalid_simulation" });
});

test("rejects wrong networks, stale or expired simulation ledgers, and a simulation timeout", async () => {
  const wrongNetwork = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ passphrase: Networks.PUBLIC }),
    now: () => NOW,
  });
  assert.deepEqual(wrongNetwork, { ok: false, reason: "wrong_network" });

  const regressed = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ simulationLedger: LATEST_LEDGER - 1 }),
    now: () => NOW,
  });
  assert.deepEqual(regressed, { ok: false, reason: "ledger_regression" });

  const expired = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ simulationLedger: target().baseline.liveUntilLedgerSeq }),
    now: () => NOW,
  });
  assert.deepEqual(expired, { ok: false, reason: "entry_expired" });

  const timeout = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({ hangOnSimulation: true }),
    timeoutMs: 20,
    now: () => NOW,
  });
  assert.deepEqual(timeout, { ok: false, reason: "timeout" });
});

test("rejects a baseline that expires while simulation is in flight", async () => {
  let clockReads = 0;
  const result = await simulateTestnetContractOpsExtension(target(), 100_001, {
    fetch: simulationFetch({}),
    now: () => (clockReads++ < 2 ? NOW : NOW + CONTRACT_OPS_EXTENSION_FRESHNESS_MS),
  });
  assert.deepEqual(result, { ok: false, reason: "expired_during_simulation" });
});
