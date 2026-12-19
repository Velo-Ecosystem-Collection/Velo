import assert from "node:assert/strict";
import test from "node:test";

import { Address, Networks, StrKey, xdr } from "@stellar/stellar-sdk";

import { runContractOpsSmoke } from "../scripts/contract-ops-testnet-smoke.ts";
import { deriveContractCodeKey, deriveContractInstanceKey } from "./contract-ops-ledger-keys.ts";

const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const wasmHash = Buffer.alloc(32, 2);
const instanceKey = deriveContractInstanceKey(contractId);
const codeKey = deriveContractCodeKey(wasmHash.toString("hex"));

function rpcResponse(result: unknown, id = 1) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

function ledgerRow(key: xdr.LedgerKey, data: xdr.LedgerEntryData, liveUntilLedgerSeq: number) {
  return {
    key: key.toXDR("base64"),
    xdr: data.toXDR("base64"),
    liveUntilLedgerSeq,
  };
}

function instanceRow(liveUntilLedgerSeq: number) {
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
  return ledgerRow(instanceKey, data, liveUntilLedgerSeq);
}

function codeRow(liveUntilLedgerSeq: number) {
  const data = xdr.LedgerEntryData.contractCode(
    new xdr.ContractCodeEntry({
      ext: new xdr.ContractCodeEntryExt(0),
      hash: wasmHash,
      code: Buffer.from([0]),
    }),
  );
  return ledgerRow(codeKey, data, liveUntilLedgerSeq);
}

function fetchWithResponses(responses: Response[]) {
  const calls: Array<{ method: string }> = [];
  const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    assert.ok(init?.body);
    const request = JSON.parse(String(init.body));
    calls.push(request);
    const next = responses.shift();
    assert.ok(next);
    return next;
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

test("prints matching instance and code keys with a valid zero-ledger TTL", async () => {
  const transport = fetchWithResponses([
    rpcResponse({ passphrase: Networks.TESTNET }),
    rpcResponse({ latestLedger: 100, entries: [instanceRow(120)] }),
    rpcResponse({ latestLedger: 101, entries: [codeRow(101), instanceRow(101)] }),
  ]);
  const result = await runContractOpsSmoke(contractId, { fetch: transport.fetch });

  assert.equal(result.exitCode, 0);
  assert.ok(result.report);
  const instance = result.report.entries.instance;
  const code = result.report.entries.code;
  assert.ok(instance);
  assert.ok(code);
  assert.equal(result.report.outcome, "success");
  assert.equal(instance.key, instanceKey.toXDR("base64"));
  assert.equal(code.key, codeKey.toXDR("base64"));
  assert.equal(instance.liveUntilLedgerSeq, 101);
  assert.equal(code.observedLedger, 101);
  assert.equal(instance.remainingLedgers, 0);
  assert.equal(code.remainingLedgers, 0);
  assert.deepEqual(
    transport.calls.map(({ method }) => method),
    ["getNetwork", "getLedgerEntries", "getLedgerEntries"],
  );
});

test("rejects invalid contract IDs without making RPC requests", async () => {
  let calls = 0;
  const result = await runContractOpsSmoke("not-a-contract-id", {
    fetch: async () => {
      calls += 1;
      return rpcResponse({});
    },
  });

  assert.equal(result.exitCode, 2);
  assert.equal(result.report, null);
  assert.equal(calls, 0);
});

test("reports partial and unavailable reads with a failing exit code", async () => {
  const partialTransport = fetchWithResponses([
    rpcResponse({ passphrase: Networks.TESTNET }),
    rpcResponse({ latestLedger: 100, entries: [instanceRow(120)] }),
    rpcResponse({ latestLedger: 101, entries: [instanceRow(110)] }),
  ]);
  const partial = await runContractOpsSmoke(contractId, { fetch: partialTransport.fetch });
  assert.equal(partial.exitCode, 1);
  assert.ok(partial.report);
  const partialInstance = partial.report.entries.instance;
  assert.ok(partialInstance);
  assert.equal(partial.report.outcome, "instance_only");
  assert.equal(partialInstance.key, instanceKey.toXDR("base64"));
  assert.equal("code" in partial.report.entries, false);

  const unavailableTransport = fetchWithResponses([
    rpcResponse({ passphrase: Networks.TESTNET }),
    rpcResponse({ latestLedger: 100, entries: [] }),
  ]);
  const unavailable = await runContractOpsSmoke(contractId, {
    fetch: unavailableTransport.fetch,
  });
  assert.equal(unavailable.exitCode, 1);
  assert.ok(unavailable.report);
  assert.equal(unavailable.report.outcome, "unavailable");
  assert.deepEqual(unavailable.report.entries, {});
});

test("rejects a non-Testnet RPC response", async () => {
  const transport = fetchWithResponses([rpcResponse({ passphrase: Networks.PUBLIC })]);
  const result = await runContractOpsSmoke(contractId, { fetch: transport.fetch });

  assert.equal(result.exitCode, 1);
  assert.ok(result.report);
  assert.equal(result.report.error, "wrong_network");
  assert.equal(transport.calls.length, 1);
});

test("sanitizes RPC errors in the smoke report", async () => {
  const transport = fetchWithResponses([
    new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        error: { message: "provider secret token must not be printed" },
      }),
    ),
  ]);
  const result = await runContractOpsSmoke(contractId, { fetch: transport.fetch });

  assert.equal(result.exitCode, 1);
  assert.ok(result.report);
  assert.equal(result.report.error, "rpc_unavailable");
  assert.equal(JSON.stringify(result).includes("provider secret"), false);
});
