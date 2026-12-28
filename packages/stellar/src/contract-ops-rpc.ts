import { Networks, xdr } from "@stellar/stellar-sdk";

import {
  decodeContractInstanceExecutable,
  deriveContractInstanceKey,
} from "./contract-ops-ledger-keys.ts";
import { validateSignedTestnetContractOpsExtension } from "./transaction-envelope.ts";

export const TESTNET_CONTRACT_OPS_RPC_DEFAULT_URL = "https://soroban-testnet.stellar.org";
export const TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS = 8_000;
export const TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_SIMULATION_TRANSACTION_XDR_LENGTH = 64 * 1024;

export type TestnetContractOpsRpcFailureReason =
  | "invalid_configuration"
  | "invalid_endpoint"
  | "invalid_keys"
  | "wrong_network"
  | "timeout"
  | "rpc_unavailable"
  | "malformed_response"
  | "wasm_hash_mismatch";

export type TestnetContractOpsLedgerEntriesResult =
  | {
      ok: true;
      latestLedger: number;
      entries: readonly unknown[];
    }
  | {
      ok: false;
      reason: TestnetContractOpsRpcFailureReason;
    };

export type TestnetContractOpsSimulationResult =
  | Readonly<{
      ok: true;
      latestLedger: number;
      transactionDataXdr: string;
      minResourceFee: string;
      hasRestorePreamble: boolean;
    }>
  | Readonly<{ ok: false; reason: TestnetContractOpsRpcFailureReason | "simulation_failed" }>;

export type TestnetContractOpsTtlObservation = Readonly<{
  liveUntilLedgerSeq: number;
  observedLedger: number;
  remainingLedgers: number;
  observedAt: number;
  wasmHash: string;
}>;

export type TestnetContractOpsTtlResult =
  | {
      ok: true;
      outcome: "success" | "instance_only" | "code_only" | "unavailable" | "unsupported";
      /** True when a paired ledger response confirmed a WASM instance even if its TTL was unusable. */
      verifiedWasmInstance?: true;
      instance?: TestnetContractOpsTtlObservation;
      code?: TestnetContractOpsTtlObservation;
    }
  | { ok: false; reason: TestnetContractOpsRpcFailureReason | "invalid_contract_id" };

export type TestnetContractOpsRpcOptions = Readonly<{
  /** Trusted server-side HTTPS endpoint. Never pass a browser-supplied URL. */
  rpcUrl?: string;
  /** Injectable transport for deterministic tests and trusted server adapters. */
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
  /** Require both executable reads to match a previously verified tracker hash. */
  expectedWasmHash?: string;
}>;

export type TestnetContractOpsSubmissionStatus =
  | "pending"
  | "duplicate"
  | "confirmed"
  | "failed"
  | "rejected"
  | "unknown"
  | "not_sent";

export type TestnetContractOpsSubmissionResult = Readonly<{
  status: TestnetContractOpsSubmissionStatus;
  inclusionLedger?: number;
}>;

export type TestnetContractOpsTransactionLookup = Readonly<
  { status: "not_found" | "unknown" } | { status: "confirmed" | "failed"; inclusionLedger: number }
>;

export type TestnetContractOpsReceiptExpectation = Readonly<{
  sourceAddress: string;
  minimumLedger: number;
}>;

type JsonRpcEnvelope = {
  jsonrpc?: unknown;
  id?: unknown;
  result?: unknown;
  error?: unknown;
};

type Deadline = {
  signal: AbortSignal;
  didTimeout(): boolean;
  dispose(): void;
};

const JSON_RPC_ID = 1;
const RPC_RESPONSE_HEADERS = {
  accept: "application/json",
  "content-type": "application/json",
};

/** Read one or two ledger keys from a server-selected Stellar Testnet RPC. */
export async function readTestnetContractOpsLedgerEntries(
  keys: readonly xdr.LedgerKey[],
  options: TestnetContractOpsRpcOptions = {},
): Promise<TestnetContractOpsLedgerEntriesResult> {
  const endpoint = resolveEndpoint(options.rpcUrl);
  if (endpoint === null) return { ok: false, reason: "invalid_endpoint" };

  const encodedKeys = encodeKeys(keys);
  if (encodedKeys === null) return { ok: false, reason: "invalid_keys" };

  return runTestnetRead(options, (endpoint, requestFetch, signal) =>
    readLedgerEntries(endpoint, encodedKeys, requestFetch, signal),
  );
}

/** Simulate one unsigned Soroban transaction using the bounded Testnet RPC boundary. */
export async function simulateTestnetContractOpsTransaction(
  unsignedXdr: string,
  options: TestnetContractOpsRpcOptions = {},
): Promise<TestnetContractOpsSimulationResult> {
  if (
    typeof unsignedXdr !== "string" ||
    unsignedXdr.length === 0 ||
    unsignedXdr.length > MAX_SIMULATION_TRANSACTION_XDR_LENGTH ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(unsignedXdr)
  ) {
    return { ok: false, reason: "invalid_configuration" };
  }

  return runTestnetRead(options, async (endpoint, requestFetch, signal) => {
    const result = await rpcRequest(
      endpoint,
      "simulateTransaction",
      { transaction: unsignedXdr, xdrFormat: "base64" },
      requestFetch,
      signal,
    );
    if (result.status === "error") return { ok: false, reason: result.reason };
    if (!isRecord(result.value)) return { ok: false, reason: "malformed_response" };
    if (typeof result.value.error === "string") {
      return { ok: false, reason: "simulation_failed" };
    }

    const { latestLedger, transactionData, minResourceFee, restorePreamble } = result.value;
    if (
      typeof latestLedger !== "number" ||
      !Number.isSafeInteger(latestLedger) ||
      latestLedger <= 0 ||
      typeof transactionData !== "string" ||
      typeof minResourceFee !== "string"
    ) {
      return { ok: false, reason: "malformed_response" };
    }

    return {
      ok: true,
      latestLedger,
      transactionDataXdr: transactionData,
      minResourceFee,
      hasRestorePreamble: restorePreamble !== undefined,
    };
  });
}

/** Submit one signed Testnet transaction and resolve an interrupted send by its known hash. */
export async function submitTestnetContractOpsTransaction(
  signedXdr: string,
  transactionHash: string,
  options: TestnetContractOpsRpcOptions &
    Readonly<{
      authorizeSend?: () => Promise<boolean>;
      receiptExpectation?: TestnetContractOpsReceiptExpectation;
    }> = {},
): Promise<TestnetContractOpsSubmissionResult> {
  if (
    typeof signedXdr !== "string" ||
    signedXdr.length === 0 ||
    signedXdr.length > MAX_SIMULATION_TRANSACTION_XDR_LENGTH ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(signedXdr) ||
    !/^[0-9a-f]{64}$/i.test(transactionHash)
  ) {
    return { status: "unknown" };
  }

  const sendResult = await runTestnetRead(options, async (endpoint, requestFetch, signal) => {
    if (options.authorizeSend && !(await options.authorizeSend().catch(() => false))) {
      return { ok: true, status: "not_sent" as const };
    }
    const response = await rpcRequest(
      endpoint,
      "sendTransaction",
      { transaction: signedXdr },
      requestFetch,
      signal,
    );
    if (response.status === "error") return { ok: false, reason: response.reason };
    if (!isRecord(response.value) || typeof response.value.status !== "string") {
      return { ok: false, reason: "malformed_response" };
    }
    if (
      typeof response.value.hash !== "string" ||
      response.value.hash.toLowerCase() !== transactionHash.toLowerCase()
    ) {
      return { ok: false, reason: "malformed_response" };
    }
    if (response.value.status === "PENDING") return { ok: true, status: "pending" as const };
    if (response.value.status === "DUPLICATE") return { ok: true, status: "duplicate" as const };
    if (response.value.status === "ERROR") return { ok: true, status: "rejected" as const };
    return { ok: false, reason: "rpc_unavailable" };
  });

  if (sendResult.ok) {
    if (sendResult.status !== "pending" && sendResult.status !== "duplicate") {
      return { status: sendResult.status };
    }
    const receipt = await getTestnetContractOpsTransaction(
      transactionHash,
      options.receiptExpectation ?? { sourceAddress: "", minimumLedger: 1 },
      options,
    );
    if (receipt.status === "confirmed" || receipt.status === "failed") return receipt;
    return { status: sendResult.status };
  }
  if (sendResult.reason === "wrong_network" || sendResult.reason === "invalid_endpoint") {
    return { status: "unknown" };
  }

  const lookup = await getTestnetContractOpsTransaction(
    transactionHash,
    options.receiptExpectation ?? { sourceAddress: "", minimumLedger: 1 },
    options,
  );
  if (lookup.status === "confirmed" || lookup.status === "failed") return lookup;
  return { status: "unknown" };
}

/** Read and validate one saved transaction receipt without submitting the transaction. */
export async function getTestnetContractOpsTransaction(
  transactionHash: string,
  expectation: TestnetContractOpsReceiptExpectation,
  options: TestnetContractOpsRpcOptions = {},
): Promise<TestnetContractOpsTransactionLookup> {
  if (
    !/^[0-9a-f]{64}$/i.test(transactionHash) ||
    !Number.isSafeInteger(expectation.minimumLedger) ||
    expectation.minimumLedger < 1 ||
    expectation.minimumLedger > 0xffff_ffff
  ) {
    return { status: "unknown" };
  }
  return runTestnetRead(options, async (endpoint, requestFetch, signal) => {
    const response = await rpcRequest(
      endpoint,
      "getTransaction",
      { hash: transactionHash, xdrFormat: "base64" },
      requestFetch,
      signal,
    );
    if (response.status !== "ok" || !isRecord(response.value)) {
      return { ok: false, reason: "malformed_response" };
    }
    const receipt = response.value;
    if (
      typeof receipt.txHash !== "string" ||
      receipt.txHash.toLowerCase() !== transactionHash.toLowerCase() ||
      !validLedger(receipt.latestLedger) ||
      !validLedger(receipt.oldestLedger) ||
      receipt.oldestLedger > receipt.latestLedger
    ) {
      return { ok: false, reason: "malformed_response" };
    }
    if (receipt.status === "NOT_FOUND") {
      return receipt.ledger === 0
        ? { ok: true, status: "not_found" as const }
        : { ok: false, reason: "malformed_response" };
    }
    if (
      (receipt.status !== "SUCCESS" && receipt.status !== "FAILED") ||
      !validLedger(receipt.ledger) ||
      receipt.ledger < receipt.oldestLedger ||
      receipt.ledger > receipt.latestLedger ||
      receipt.ledger < expectation.minimumLedger ||
      receipt.feeBump !== false ||
      typeof receipt.envelopeXdr !== "string" ||
      typeof receipt.resultXdr !== "string" ||
      receipt.resultXdr.length === 0 ||
      receipt.resultXdr.length > MAX_SIMULATION_TRANSACTION_XDR_LENGTH ||
      !isCanonicalBase64(receipt.resultXdr)
    ) {
      return { ok: false, reason: "malformed_response" };
    }

    try {
      validateSignedTestnetContractOpsExtension(receipt.envelopeXdr, {
        sourceAddress: expectation.sourceAddress,
        preparedHash: transactionHash,
      });
      const result = xdr.TransactionResult.fromXDR(receipt.resultXdr, "base64");
      const resultStatus = result.result().switch().name;
      if (
        (receipt.status === "SUCCESS" && resultStatus !== "txSuccess") ||
        (receipt.status === "FAILED" && resultStatus !== "txFailed")
      ) {
        return { ok: false, reason: "malformed_response" };
      }
    } catch {
      return { ok: false, reason: "malformed_response" };
    }

    return {
      ok: true,
      status: receipt.status === "SUCCESS" ? ("confirmed" as const) : ("failed" as const),
      inclusionLedger: receipt.ledger,
    };
  }).then((result) => (result.ok ? result : { status: "unknown" as const }));
}

function validLedger(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 0xffff_ffff
  );
}

function isCanonicalBase64(value: string): boolean {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    return false;
  }
  return Buffer.from(value, "base64").toString("base64") === value;
}

/** Discover the executable, then observe the instance and its linked WASM code together. */
export async function readTestnetContractOpsTtl(
  contractId: string,
  options: TestnetContractOpsRpcOptions = {},
): Promise<TestnetContractOpsTtlResult> {
  if (options.expectedWasmHash !== undefined && !/^[0-9a-f]{64}$/i.test(options.expectedWasmHash)) {
    return { ok: false, reason: "invalid_configuration" };
  }

  let instanceKey: xdr.LedgerKey;
  try {
    instanceKey = deriveContractInstanceKey(contractId);
  } catch {
    return { ok: false, reason: "invalid_contract_id" };
  }

  return runTestnetRead(options, async (endpoint, requestFetch, signal) => {
    const instanceKeyXdr = instanceKey.toXDR("base64");
    const discovery = await readLedgerEntries(endpoint, [instanceKeyXdr], requestFetch, signal);
    if (!discovery.ok) return discovery;

    const discoveredRow = findUniqueRow(discovery.entries, instanceKeyXdr);
    const discoveredExecutable = decodeInstance(instanceKey, discoveredRow);
    if (discoveredExecutable.kind === "unsupported") {
      return { ok: true, outcome: "unsupported" };
    }
    if (discoveredExecutable.kind !== "wasm") {
      return { ok: true, outcome: "unavailable" };
    }
    if (
      options.expectedWasmHash !== undefined &&
      discoveredExecutable.wasmHash !== options.expectedWasmHash.toLowerCase()
    ) {
      return { ok: false, reason: "wasm_hash_mismatch" };
    }

    const codeKey = discoveredExecutable.codeKey;
    const codeKeyXdr = codeKey.toXDR("base64");
    const paired = await readLedgerEntries(
      endpoint,
      [instanceKeyXdr, codeKeyXdr],
      requestFetch,
      signal,
    );
    if (!paired.ok) return paired;
    if (paired.latestLedger < discovery.latestLedger) {
      return { ok: true, outcome: "unavailable" };
    }

    const instanceRow = findUniqueRow(paired.entries, instanceKeyXdr);
    const executable = decodeInstance(instanceKey, instanceRow);
    if (executable.kind === "unsupported") {
      return { ok: true, outcome: "unsupported" };
    }
    if (executable.kind !== "wasm") {
      return { ok: true, outcome: "unavailable" };
    }
    if (
      options.expectedWasmHash !== undefined &&
      executable.wasmHash !== options.expectedWasmHash.toLowerCase()
    ) {
      return { ok: false, reason: "wasm_hash_mismatch" };
    }

    const observedAt = Date.now();
    const instance = normalizeTtl(
      instanceRow,
      paired.latestLedger,
      observedAt,
      executable.wasmHash,
    );
    const codeRow = findUniqueRow(paired.entries, codeKeyXdr);
    const code =
      executable.wasmHash === discoveredExecutable.wasmHash && isMatchingCode(codeKey, codeRow)
        ? normalizeTtl(codeRow, paired.latestLedger, observedAt, executable.wasmHash)
        : undefined;

    if (instance && code) return { ok: true, outcome: "success", instance, code };
    if (instance) return { ok: true, outcome: "instance_only", instance };
    if (code) return { ok: true, outcome: "code_only", code };
    return { ok: true, outcome: "unavailable", verifiedWasmInstance: true };
  });
}

type RpcFailure = { ok: false; reason: TestnetContractOpsRpcFailureReason };

async function runTestnetRead<T extends { ok: boolean }>(
  options: TestnetContractOpsRpcOptions,
  operation: (
    endpoint: string,
    requestFetch: typeof globalThis.fetch,
    signal: AbortSignal,
  ) => Promise<T | RpcFailure>,
): Promise<T | RpcFailure> {
  const endpoint = resolveEndpoint(options.rpcUrl);
  if (endpoint === null) return { ok: false, reason: "invalid_endpoint" };

  const timeoutMs = options.timeoutMs ?? TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    return { ok: false, reason: "invalid_configuration" };
  }

  const requestFetch = options.fetch ?? globalThis.fetch;
  if (typeof requestFetch !== "function") return { ok: false, reason: "rpc_unavailable" };

  const deadline = createDeadline(timeoutMs);
  const work = (async () => {
    const network = await rpcRequest(
      endpoint,
      "getNetwork",
      undefined,
      requestFetch,
      deadline.signal,
    );
    if (network.status === "error") return { ok: false, reason: network.reason } as RpcFailure;
    if (!isRecord(network.value) || typeof network.value.passphrase !== "string") {
      return { ok: false, reason: "malformed_response" } as RpcFailure;
    }
    if (network.value.passphrase !== Networks.TESTNET) {
      return { ok: false, reason: "wrong_network" } as RpcFailure;
    }
    if (deadline.signal.aborted) return { ok: false, reason: "timeout" } as RpcFailure;
    return operation(endpoint, requestFetch, deadline.signal);
  })();
  const timeout = new Promise<RpcFailure>((resolve) => {
    const timer = setTimeout(() => {
      deadline.dispose();
      resolve({ ok: false, reason: "timeout" });
    }, timeoutMs);
    work.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );
  });

  try {
    const result = await Promise.race([work, timeout]);
    return deadline.didTimeout() ? { ok: false, reason: "timeout" } : result;
  } catch {
    return deadline.didTimeout()
      ? { ok: false, reason: "timeout" }
      : { ok: false, reason: "rpc_unavailable" };
  } finally {
    deadline.dispose();
  }
}

function resolveEndpoint(value: string | undefined): string | null {
  if (value === undefined) return TESTNET_CONTRACT_OPS_RPC_DEFAULT_URL;
  if (typeof value !== "string" || value.trim() !== value || value.length === 0) return null;

  try {
    const endpoint = new URL(value);
    if (
      endpoint.protocol !== "https:" ||
      endpoint.hostname.length === 0 ||
      endpoint.username.length > 0 ||
      endpoint.password.length > 0 ||
      endpoint.hash.length > 0
    ) {
      return null;
    }
    return endpoint.toString();
  } catch {
    return null;
  }
}

function encodeKeys(keys: readonly xdr.LedgerKey[]): string[] | null {
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 2) return null;

  try {
    return keys.map((key) => {
      if (!(key instanceof xdr.LedgerKey)) throw new TypeError("Invalid ledger key");
      return key.toXDR("base64");
    });
  } catch {
    return null;
  }
}

function findUniqueRow(
  entries: readonly unknown[],
  expectedKey: string,
): Record<string, unknown> | undefined {
  let match: Record<string, unknown> | undefined;
  for (const entry of entries) {
    if (!isRecord(entry) || entry.key !== expectedKey) continue;
    if (match) return undefined;
    match = entry;
  }
  return match;
}

function decodeInstance(instanceKey: xdr.LedgerKey, row: Record<string, unknown> | undefined) {
  if (typeof row?.xdr !== "string") {
    return decodeContractInstanceExecutable(instanceKey, undefined);
  }
  try {
    return decodeContractInstanceExecutable(
      instanceKey,
      xdr.LedgerEntryData.fromXDR(row.xdr, "base64"),
    );
  } catch {
    return decodeContractInstanceExecutable(instanceKey, undefined);
  }
}

function isMatchingCode(codeKey: xdr.LedgerKey, row: Record<string, unknown> | undefined): boolean {
  if (typeof row?.xdr !== "string") return false;
  try {
    const code = xdr.LedgerEntryData.fromXDR(row.xdr, "base64").contractCode();
    return code.hash().equals(codeKey.contractCode().hash());
  } catch {
    return false;
  }
}

function normalizeTtl(
  row: Record<string, unknown> | undefined,
  observedLedger: number,
  observedAt: number,
  wasmHash: string,
): TestnetContractOpsTtlObservation | undefined {
  const liveUntilLedgerSeq = row?.liveUntilLedgerSeq;
  const lastModifiedLedgerSeq = row?.lastModifiedLedgerSeq;
  if (
    typeof liveUntilLedgerSeq !== "number" ||
    !Number.isSafeInteger(liveUntilLedgerSeq) ||
    liveUntilLedgerSeq < observedLedger ||
    liveUntilLedgerSeq > 0xffffffff ||
    (lastModifiedLedgerSeq !== undefined &&
      (typeof lastModifiedLedgerSeq !== "number" ||
        !Number.isSafeInteger(lastModifiedLedgerSeq) ||
        lastModifiedLedgerSeq < 1 ||
        lastModifiedLedgerSeq > observedLedger))
  ) {
    return undefined;
  }
  return {
    liveUntilLedgerSeq,
    observedLedger,
    remainingLedgers: liveUntilLedgerSeq - observedLedger,
    observedAt,
    wasmHash,
  };
}

function createDeadline(timeoutMs: number): Deadline {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    dispose: () => clearTimeout(timer),
  };
}

async function readLedgerEntries(
  endpoint: string,
  keys: readonly string[],
  requestFetch: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<TestnetContractOpsLedgerEntriesResult> {
  if (signal.aborted) return { ok: false, reason: "timeout" };

  const ledger = await rpcRequest(endpoint, "getLedgerEntries", { keys }, requestFetch, signal);
  if (ledger.status === "error") return { ok: false, reason: ledger.reason };
  if (!isRecord(ledger.value) || !Number.isSafeInteger(ledger.value.latestLedger)) {
    return { ok: false, reason: "malformed_response" };
  }
  const latestLedger = ledger.value.latestLedger as number;
  if (latestLedger <= 0) return { ok: false, reason: "malformed_response" };
  const entries = ledger.value.entries;
  if (entries !== undefined && entries !== null && !Array.isArray(entries)) {
    return { ok: false, reason: "malformed_response" };
  }

  return { ok: true, latestLedger, entries: entries ?? [] };
}

async function rpcRequest(
  endpoint: string,
  method:
    | "getNetwork"
    | "getLedgerEntries"
    | "simulateTransaction"
    | "sendTransaction"
    | "getTransaction",
  params:
    | { keys: readonly string[] }
    | { transaction: string; xdrFormat?: "base64" }
    | { hash: string; xdrFormat?: "base64" }
    | undefined,
  requestFetch: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<
  { status: "ok"; value: unknown } | { status: "error"; reason: TestnetContractOpsRpcFailureReason }
> {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: JSON_RPC_ID,
    method,
    ...(params === undefined ? {} : { params }),
  });

  let response: Response;
  try {
    response = await requestFetch(endpoint, {
      method: "POST",
      headers: RPC_RESPONSE_HEADERS,
      body,
      redirect: "error",
      signal,
    });
  } catch {
    return { status: "error", reason: signal.aborted ? "timeout" : "rpc_unavailable" };
  }
  if (!response.ok) return { status: "error", reason: "rpc_unavailable" };

  const text = await readBoundedBody(response, signal);
  if (text.status !== "ok") return { status: "error", reason: text.reason };

  let envelope: JsonRpcEnvelope;
  try {
    envelope = JSON.parse(text.value) as JsonRpcEnvelope;
  } catch {
    return { status: "error", reason: "malformed_response" };
  }
  if (!isRecord(envelope) || envelope.jsonrpc !== "2.0" || envelope.id !== JSON_RPC_ID) {
    return { status: "error", reason: "malformed_response" };
  }
  if (envelope.error !== undefined) return { status: "error", reason: "rpc_unavailable" };
  if (!Object.prototype.hasOwnProperty.call(envelope, "result")) {
    return { status: "error", reason: "malformed_response" };
  }
  return { status: "ok", value: envelope.result };
}

async function readBoundedBody(
  response: Response,
  signal: AbortSignal,
): Promise<
  | { status: "ok"; value: string }
  | { status: "error"; reason: "timeout" | "rpc_unavailable" | "malformed_response" }
> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 0) {
      return { status: "error", reason: "malformed_response" };
    }
    if (declaredLength > TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES) {
      return { status: "error", reason: "malformed_response" };
    }
  }

  if (response.body === null) return { status: "error", reason: "malformed_response" };
  const reader = response.body.getReader();
  const cancelOnAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    if (signal.aborted) return { status: "error", reason: "timeout" };
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      totalBytes += chunk.value.byteLength;
      if (totalBytes > TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        return { status: "error", reason: "malformed_response" };
      }
      chunks.push(chunk.value);
    }
  } catch {
    return { status: "error", reason: signal.aborted ? "timeout" : "rpc_unavailable" };
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { status: "ok", value: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { status: "error", reason: "malformed_response" };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
