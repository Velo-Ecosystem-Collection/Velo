import assert from "node:assert/strict";
import test from "node:test";

import { Address, Networks, StrKey, xdr } from "@stellar/stellar-sdk";

import { deriveContractInstanceKey } from "./contract-ops-ledger-keys.ts";
import { readTestnetContractOpsTtl } from "./contract-ops-rpc.ts";

const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const instanceKey = deriveContractInstanceKey(contractId);
const hash = Buffer.alloc(32, 2);
const codeKey = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));

function instanceRow(wasmHash = hash, liveUntilLedgerSeq: unknown = 150) {
  const data = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
          storage: null,
        }),
      ),
    }),
  );
  return { key: instanceKey.toXDR("base64"), xdr: data.toXDR("base64"), liveUntilLedgerSeq };
}

function codeRow(codeHash = hash, liveUntilLedgerSeq: unknown = 160) {
  const data = xdr.LedgerEntryData.contractCode(
    new xdr.ContractCodeEntry({
      ext: new xdr.ContractCodeEntryExt(0),
      hash: codeHash,
      code: Buffer.from([0]),
    }),
  );
  return { key: codeKey.toXDR("base64"), xdr: data.toXDR("base64"), liveUntilLedgerSeq };
}

function rpcResult(result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
}

function reader(
  discoveryRows: unknown[],
  pairedRows: unknown[],
  discoveryLedger = 100,
  pairedLedger = 101,
) {
  const responses = [
    rpcResult({ passphrase: Networks.TESTNET }),
    rpcResult({ latestLedger: discoveryLedger, entries: discoveryRows }),
    rpcResult({ latestLedger: pairedLedger, entries: pairedRows }),
  ];
  const requests: Array<{ method: string; params?: { keys: string[] } }> = [];
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    const response = responses.shift();
    assert.ok(response);
    return response;
  }) as typeof fetch;
  return { fetcher, requests };
}

test("reads both TTLs from the paired response regardless of row order", async () => {
  const { fetcher, requests } = reader(
    [instanceRow(hash, 120)],
    [codeRow(hash, 101), instanceRow(hash, 101)],
  );
  const before = Date.now();
  const result = await readTestnetContractOpsTtl(contractId, { fetch: fetcher });
  const after = Date.now();

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.outcome, "success");
  assert.deepEqual(result.instance && { ...result.instance, observedAt: 0 }, {
    liveUntilLedgerSeq: 101,
    observedLedger: 101,
    remainingLedgers: 0,
    observedAt: 0,
    wasmHash: hash.toString("hex"),
  });
  assert.equal(result.code?.remainingLedgers, 0);
  const suppliedLowTtlThreshold = 0;
  assert.equal(result.instance?.remainingLedgers, suppliedLowTtlThreshold);
  assert.equal(result.code?.remainingLedgers, suppliedLowTtlThreshold);
  assert.ok(result.instance);
  assert.ok(result.instance.remainingLedgers <= suppliedLowTtlThreshold);
  assert.equal(result.code?.observedAt, result.instance?.observedAt);
  assert.ok(
    result.instance && result.instance.observedAt >= before && result.instance.observedAt <= after,
  );
  assert.deepEqual(
    requests.map((request) => request.method),
    ["getNetwork", "getLedgerEntries", "getLedgerEntries"],
  );
  assert.deepEqual(requests[1]?.params?.keys, [instanceKey.toXDR("base64")]);
  assert.deepEqual(requests[2]?.params?.keys, [
    instanceKey.toXDR("base64"),
    codeKey.toXDR("base64"),
  ]);
});

test("classifies missing discovery and paired entries as unavailable", async () => {
  const missingDiscovery = reader([], [instanceRow(), codeRow()]);
  const first = await readTestnetContractOpsTtl(contractId, { fetch: missingDiscovery.fetcher });
  assert.deepEqual(first, { ok: true, outcome: "unavailable" });
  assert.equal(missingDiscovery.requests.length, 2);

  const missingPair = reader([instanceRow()], []);
  const second = await readTestnetContractOpsTtl(contractId, { fetch: missingPair.fetcher });
  assert.deepEqual(second, { ok: true, outcome: "unavailable" });
  assert.equal(missingPair.requests.length, 3);
});

test("keeps the verified entry when the other TTL is missing or invalid", async () => {
  const instanceOnly = reader([instanceRow()], [instanceRow(), codeRow(hash, 0)]);
  const first = await readTestnetContractOpsTtl(contractId, { fetch: instanceOnly.fetcher });
  assert.equal(first.ok && first.outcome, "instance_only");
  if (first.ok) {
    assert.equal(first.instance?.remainingLedgers, 49);
    assert.equal(first.code, undefined);
  }

  const codeOnly = reader([instanceRow()], [instanceRow(hash, null), codeRow()]);
  const second = await readTestnetContractOpsTtl(contractId, { fetch: codeOnly.fetcher });
  assert.equal(second.ok && second.outcome, "code_only");
  if (second.ok) {
    assert.equal(second.instance, undefined);
    assert.equal(second.code?.remainingLedgers, 59);
  }
});

test("marks a paired WASM instance verified when both TTL readings are unusable", async () => {
  const unavailable = reader([instanceRow()], [instanceRow(hash, 0), codeRow(hash, 0)]);
  const result = await readTestnetContractOpsTtl(contractId, { fetch: unavailable.fetcher });
  assert.deepEqual(result, {
    ok: true,
    outcome: "unavailable",
    verifiedWasmInstance: true,
  });
});

test("rejects malformed, expired, and out-of-range TTL values independently", async () => {
  const invalidTtls: unknown[] = ["160", -1, 0, 0x1_0000_0000, 100];
  for (const liveUntilLedgerSeq of invalidTtls) {
    const { fetcher } = reader([instanceRow()], [instanceRow(), codeRow(hash, liveUntilLedgerSeq)]);
    const result = await readTestnetContractOpsTtl(contractId, { fetch: fetcher });
    assert.equal(result.ok && result.outcome, "instance_only");
    if (result.ok) {
      assert.equal(result.instance?.remainingLedgers, 49);
      assert.equal(result.code, undefined);
    }
  }
});

test("rejects duplicate keys and mismatched code payloads independently", async () => {
  const duplicateCode = reader([instanceRow()], [instanceRow(), codeRow(), codeRow()]);
  const first = await readTestnetContractOpsTtl(contractId, { fetch: duplicateCode.fetcher });
  assert.equal(first.ok && first.outcome, "instance_only");

  const wrongCode = reader([instanceRow()], [instanceRow(), codeRow(Buffer.alloc(32, 3))]);
  const second = await readTestnetContractOpsTtl(contractId, { fetch: wrongCode.fetcher });
  assert.equal(second.ok && second.outcome, "instance_only");

  const duplicateInstance = reader([instanceRow()], [instanceRow(), instanceRow(), codeRow()]);
  const third = await readTestnetContractOpsTtl(contractId, { fetch: duplicateInstance.fetcher });
  assert.equal(third.ok && third.outcome, "unavailable");
});

test("hash changes and ledger regression cannot publish the discovered code TTL", async () => {
  const changed = reader([instanceRow()], [instanceRow(Buffer.alloc(32, 4)), codeRow()]);
  const first = await readTestnetContractOpsTtl(contractId, { fetch: changed.fetcher });
  assert.equal(first.ok && first.outcome, "instance_only");
  if (first.ok) assert.equal(first.instance?.wasmHash, Buffer.alloc(32, 4).toString("hex"));

  const regressed = reader([instanceRow()], [instanceRow(), codeRow()], 102, 101);
  const second = await readTestnetContractOpsTtl(contractId, { fetch: regressed.fetcher });
  assert.equal(second.ok && second.outcome, "unavailable");
});

test("a pinned WASM hash rejects replacement during discovery or the paired read", async () => {
  const replacementHash = Buffer.alloc(32, 4);
  const changedAtDiscovery = reader(
    [instanceRow(replacementHash)],
    [instanceRow(replacementHash), codeRow(replacementHash)],
  );
  const discoveryResult = await readTestnetContractOpsTtl(contractId, {
    fetch: changedAtDiscovery.fetcher,
    expectedWasmHash: hash.toString("hex"),
  });
  assert.deepEqual(discoveryResult, { ok: false, reason: "wasm_hash_mismatch" });
  assert.equal(changedAtDiscovery.requests.length, 2);

  const changedDuringPair = reader(
    [instanceRow(hash)],
    [instanceRow(replacementHash), codeRow(hash)],
  );
  const pairedResult = await readTestnetContractOpsTtl(contractId, {
    fetch: changedDuringPair.fetcher,
    expectedWasmHash: hash.toString("hex"),
  });
  assert.deepEqual(pairedResult, { ok: false, reason: "wasm_hash_mismatch" });
  assert.equal(changedDuringPair.requests.length, 3);
});

test("invalid contract IDs make no RPC calls", async () => {
  let calls = 0;
  const fetcher = (async () => {
    calls++;
    throw new Error("unexpected network access");
  }) as typeof fetch;
  assert.deepEqual(await readTestnetContractOpsTtl("invalid", { fetch: fetcher }), {
    ok: false,
    reason: "invalid_contract_id",
  });
  assert.equal(calls, 0);
});

test("confirmed Stellar Asset Contracts return unsupported after discovery", async () => {
  const data = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
          storage: null,
        }),
      ),
    }),
  );
  const { fetcher, requests } = reader(
    [{ key: instanceKey.toXDR("base64"), xdr: data.toXDR("base64") }],
    [],
  );
  assert.deepEqual(await readTestnetContractOpsTtl(contractId, { fetch: fetcher }), {
    ok: true,
    outcome: "unsupported",
  });
  assert.equal(requests.length, 2);
});

test("one deadline covers network verification, discovery, and the paired read", async () => {
  let calls = 0;
  let pairedSignal: AbortSignal | undefined;
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls++;
    if (calls === 1) return rpcResult({ passphrase: Networks.TESTNET });
    if (calls === 2) return rpcResult({ latestLedger: 100, entries: [instanceRow()] });
    pairedSignal = init?.signal as AbortSignal;
    return new Promise<Response>(() => {});
  }) as typeof fetch;

  assert.deepEqual(await readTestnetContractOpsTtl(contractId, { fetch: fetcher, timeoutMs: 10 }), {
    ok: false,
    reason: "timeout",
  });
  assert.equal(calls, 3);
  assert.equal(pairedSignal?.aborted, true);
});
