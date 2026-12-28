import assert from "node:assert/strict";
import test from "node:test";

import { Networks, xdr } from "@stellar/stellar-sdk";

import { deriveContractInstanceKey } from "./contract-ops-ledger-keys.ts";
import {
  readTestnetContractOpsLedgerEntries,
  simulateTestnetContractOpsTransaction,
  submitTestnetContractOpsTransaction,
  TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES,
  TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS,
} from "./contract-ops-rpc.ts";

const CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const INSTANCE_KEY = deriveContractInstanceKey(CONTRACT_ID);
const CODE_KEY = xdr.LedgerKey.contractCode(
  new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 2) }),
);
const ENTRY = { key: "malformed-but-preserved", xdr: 4 };

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function success(id: number, result: unknown): Response {
  return response({ jsonrpc: "2.0", id, result });
}

function fetchSequence(responses: Response[]) {
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(input), init: init ?? {} });
    const next = responses.shift();
    assert.ok(next);
    return next;
  }) as typeof fetch;
  return { fetcher, requests };
}

function testnetNetworkResponse(): Response {
  return success(1, { passphrase: Networks.TESTNET });
}

test("verifies Testnet and reads one or two encoded keys in one ledger request", async () => {
  const { fetcher, requests } = fetchSequence([
    testnetNetworkResponse(),
    success(1, { latestLedger: 123, entries: [ENTRY] }),
  ]);
  const result = await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { fetch: fetcher });

  assert.deepEqual(result, { ok: true, latestLedger: 123, entries: [ENTRY] });
  assert.equal(requests.length, 2);
  assert.equal(JSON.parse(String(requests[0]?.init.body)).method, "getNetwork");
  assert.equal(JSON.parse(String(requests[1]?.init.body)).method, "getLedgerEntries");
  assert.deepEqual(JSON.parse(String(requests[1]?.init.body)).params.keys, [
    INSTANCE_KEY.toXDR("base64"),
  ]);
  assert.equal(requests[0]?.url, "https://soroban-testnet.stellar.org");
  assert.equal(requests[1]?.init.redirect, "error");
  assert.ok(requests[0]?.init.signal instanceof AbortSignal);

  const paired = fetchSequence([
    testnetNetworkResponse(),
    success(1, { latestLedger: 124, entries: [] }),
  ]);
  await readTestnetContractOpsLedgerEntries([INSTANCE_KEY, CODE_KEY], { fetch: paired.fetcher });
  assert.deepEqual(JSON.parse(String(paired.requests[1]?.init.body)).params.keys, [
    INSTANCE_KEY.toXDR("base64"),
    CODE_KEY.toXDR("base64"),
  ]);
});

test("normalizes omitted entries to empty and preserves rows for later validation", async () => {
  const omitted = fetchSequence([testnetNetworkResponse(), success(1, { latestLedger: 1 })]);
  assert.deepEqual(
    await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { fetch: omitted.fetcher }),
    {
      ok: true,
      latestLedger: 1,
      entries: [],
    },
  );

  const partial = fetchSequence([
    testnetNetworkResponse(),
    success(1, { latestLedger: 2, entries: [ENTRY, null] }),
  ]);
  assert.deepEqual(
    await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { fetch: partial.fetcher }),
    {
      ok: true,
      latestLedger: 2,
      entries: [ENTRY, null],
    },
  );
});

test("simulates only the requested unsigned XDR through the bounded Testnet RPC boundary", async () => {
  const unsignedXdr = Buffer.from("unsigned-xdr").toString("base64");
  const simulation = {
    latestLedger: 456,
    transactionData: "simulation-xdr",
    minResourceFee: "12345",
  };
  const sequence = fetchSequence([testnetNetworkResponse(), success(1, simulation)]);
  const result = await simulateTestnetContractOpsTransaction(unsignedXdr, {
    fetch: sequence.fetcher,
  });

  assert.deepEqual(result, {
    ok: true,
    latestLedger: 456,
    transactionDataXdr: "simulation-xdr",
    minResourceFee: "12345",
    hasRestorePreamble: false,
  });
  assert.equal(JSON.parse(String(sequence.requests[1]?.init.body)).method, "simulateTransaction");
  assert.deepEqual(JSON.parse(String(sequence.requests[1]?.init.body)).params, {
    transaction: unsignedXdr,
    xdrFormat: "base64",
  });
  assert.equal(sequence.requests[1]?.init.redirect, "error");
  assert.ok(sequence.requests[1]?.init.signal instanceof AbortSignal);
});

test("submits once with Testnet status and verifies the returned transaction hash", async () => {
  const transactionHash = "ab".repeat(32);
  const pending = fetchSequence([
    testnetNetworkResponse(),
    success(1, { status: "PENDING", hash: transactionHash, latestLedger: 10 }),
  ]);
  assert.deepEqual(
    await submitTestnetContractOpsTransaction("c2lnbmVk", transactionHash, {
      fetch: pending.fetcher,
    }),
    { status: "pending" },
  );
  assert.equal(JSON.parse(String(pending.requests[1]?.init.body)).method, "sendTransaction");
  assert.deepEqual(JSON.parse(String(pending.requests[1]?.init.body)).params, {
    transaction: "c2lnbmVk",
  });

  const mismatch = fetchSequence([
    testnetNetworkResponse(),
    success(1, { status: "PENDING", hash: "cd".repeat(32), latestLedger: 10 }),
    testnetNetworkResponse(),
    success(1, { status: "NOT_FOUND", txHash: transactionHash }),
  ]);
  assert.deepEqual(
    await submitTestnetContractOpsTransaction("c2lnbmVk", transactionHash, {
      fetch: mismatch.fetcher,
    }),
    { status: "unknown" },
  );
  assert.equal(JSON.parse(String(mismatch.requests[3]?.init.body)).method, "getTransaction");
});

test("looks up the known hash once when sendTransaction times out", async () => {
  const transactionHash = "ef".repeat(32);
  const requests: Array<{ method: string; params?: Record<string, string> }> = [];
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      method: string;
      params?: Record<string, string>;
    };
    requests.push(body);
    if (body.method === "getNetwork") {
      return testnetNetworkResponse();
    }
    if (body.method === "sendTransaction") throw new Error("connection closed");
    if (body.method === "getTransaction") {
      return success(1, { status: "NOT_FOUND", txHash: transactionHash });
    }
    throw new Error(`Unexpected RPC method ${body.method}`);
  }) as typeof fetch;

  assert.deepEqual(
    await submitTestnetContractOpsTransaction("c2lnbmVk", transactionHash, { fetch: fetcher }),
    { status: "unknown" },
  );
  assert.deepEqual(
    requests.map((request) => request.method),
    ["getNetwork", "sendTransaction", "getNetwork", "getTransaction"],
  );
  assert.equal(requests[3]?.params?.hash, transactionHash);
});

test("rechecks send authorization after Testnet preflight and before transmission", async () => {
  const transactionHash = "12".repeat(32);
  const sequence = fetchSequence([testnetNetworkResponse()]);
  assert.deepEqual(
    await submitTestnetContractOpsTransaction("c2lnbmVk", transactionHash, {
      fetch: sequence.fetcher,
      authorizeSend: async () => false,
    }),
    { status: "not_sent" },
  );
  assert.deepEqual(
    sequence.requests.map((request) => JSON.parse(String(request.init.body)).method),
    ["getNetwork"],
  );
});

test("sanitizes simulation failures and enforces the response size limit", async () => {
  const unsignedXdr = Buffer.from("unsigned-xdr").toString("base64");
  const failure = fetchSequence([
    testnetNetworkResponse(),
    success(1, { latestLedger: 456, error: "provider detail" }),
  ]);
  assert.deepEqual(
    await simulateTestnetContractOpsTransaction(unsignedXdr, { fetch: failure.fetcher }),
    { ok: false, reason: "simulation_failed" },
  );

  const malformed = fetchSequence([
    testnetNetworkResponse(),
    success(1, { latestLedger: 456, transactionData: "xdr" }),
  ]);
  assert.deepEqual(
    await simulateTestnetContractOpsTransaction(unsignedXdr, { fetch: malformed.fetcher }),
    { ok: false, reason: "malformed_response" },
  );

  const large = new Response(new Uint8Array(TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES + 1), {
    headers: { "content-length": String(TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES + 1) },
  });
  const oversized = fetchSequence([testnetNetworkResponse(), large]);
  assert.deepEqual(
    await simulateTestnetContractOpsTransaction(unsignedXdr, { fetch: oversized.fetcher }),
    { ok: false, reason: "malformed_response" },
  );

  let calls = 0;
  const unusedFetch = (async () => {
    calls += 1;
    return testnetNetworkResponse();
  }) as typeof fetch;
  assert.deepEqual(await simulateTestnetContractOpsTransaction("bad-xdr", { fetch: unusedFetch }), {
    ok: false,
    reason: "invalid_configuration",
  });
  assert.deepEqual(
    await simulateTestnetContractOpsTransaction("A".repeat(64 * 1024 + 1), { fetch: unusedFetch }),
    { ok: false, reason: "invalid_configuration" },
  );
  assert.equal(calls, 0);
});

test("rejects unsafe endpoints and invalid key lists before network access", async () => {
  let calls = 0;
  const fetcher = (async () => {
    calls += 1;
    return testnetNetworkResponse();
  }) as typeof fetch;

  for (const rpcUrl of [
    "http://localhost:8000",
    "https://user:secret@example.com",
    "https://rpc.example/#fragment",
  ]) {
    assert.deepEqual(
      await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { rpcUrl, fetch: fetcher }),
      {
        ok: false,
        reason: "invalid_endpoint",
      },
    );
  }
  assert.deepEqual(await readTestnetContractOpsLedgerEntries([], { fetch: fetcher }), {
    ok: false,
    reason: "invalid_keys",
  });
  assert.deepEqual(await readTestnetContractOpsLedgerEntries([{}] as never, { fetch: fetcher }), {
    ok: false,
    reason: "invalid_keys",
  });
  assert.equal(calls, 0);
});

test("blocks ledger reads on a wrong or malformed network response", async () => {
  for (const [network, expectedReason] of [
    [success(1, { passphrase: Networks.PUBLIC }), "wrong_network"],
    [success(1, { passphrase: 4 }), "malformed_response"],
    [
      response({ jsonrpc: "2.0", id: 999, result: { passphrase: Networks.TESTNET } }),
      "malformed_response",
    ],
  ] as const) {
    const sequence = fetchSequence([network]);
    const result = await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], {
      fetch: sequence.fetcher,
    });
    assert.equal(result.ok, false);
    assert.equal(sequence.requests.length, 1);
    if (!result.ok) {
      assert.equal(result.reason, expectedReason);
    }
  }
});

test("returns sanitized failures for malformed responses, provider errors, and oversized bodies", async () => {
  const mismatchedId = fetchSequence([
    response({ jsonrpc: "2.0", id: 9, result: { passphrase: Networks.TESTNET } }),
  ]);
  assert.deepEqual(
    await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { fetch: mismatchedId.fetcher }),
    {
      ok: false,
      reason: "malformed_response",
    },
  );

  const providerError = fetchSequence([
    testnetNetworkResponse(),
    response({ jsonrpc: "2.0", id: 1, error: { message: "secret endpoint detail" } }),
  ]);
  assert.deepEqual(
    await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { fetch: providerError.fetcher }),
    {
      ok: false,
      reason: "rpc_unavailable",
    },
  );

  const large = new Response(new Uint8Array(TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES + 1), {
    headers: { "content-length": String(TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES + 1) },
  });
  const oversized = fetchSequence([large]);
  assert.deepEqual(
    await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { fetch: oversized.fetcher }),
    {
      ok: false,
      reason: "malformed_response",
    },
  );

  const streamedLargeBody = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    }),
  );
  const streamedLarge = fetchSequence([streamedLargeBody]);
  assert.deepEqual(
    await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], { fetch: streamedLarge.fetcher }),
    {
      ok: false,
      reason: "malformed_response",
    },
  );
});

test("applies one aborting deadline across preflight and ledger read", async () => {
  let calls = 0;
  let signal: AbortSignal | undefined;
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    signal = init?.signal as AbortSignal;
    return await new Promise<Response>(() => {});
  }) as typeof fetch;
  const startedAt = Date.now();
  const result = await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], {
    fetch: fetcher,
    timeoutMs: 10,
  });

  assert.deepEqual(result, { ok: false, reason: "timeout" });
  assert.equal(calls, 1);
  assert.equal(signal?.aborted, true);
  assert.ok(Date.now() - startedAt < TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS);
});

test("cancels a response body stream when the shared deadline expires", async () => {
  let bodyCancelled = false;
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    const method = JSON.parse(String(init?.body)).method;
    if (method === "getNetwork") return testnetNetworkResponse();
    return new Response(
      new ReadableStream({
        pull() {
          return new Promise<void>(() => {});
        },
        cancel() {
          bodyCancelled = true;
        },
      }),
    );
  }) as typeof fetch;

  const result = await readTestnetContractOpsLedgerEntries([INSTANCE_KEY], {
    fetch: fetcher,
    timeoutMs: 10,
  });
  assert.deepEqual(result, { ok: false, reason: "timeout" });
  assert.equal(bodyCancelled, true);
});
