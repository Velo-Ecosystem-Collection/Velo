import { Networks, xdr } from "@stellar/stellar-sdk";

export const TESTNET_CONTRACT_OPS_RPC_DEFAULT_URL = "https://soroban-testnet.stellar.org";
export const TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS = 8_000;
export const TESTNET_CONTRACT_OPS_RPC_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export type TestnetContractOpsRpcFailureReason =
  | "invalid_configuration"
  | "invalid_endpoint"
  | "invalid_keys"
  | "wrong_network"
  | "timeout"
  | "rpc_unavailable"
  | "malformed_response";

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

export type TestnetContractOpsRpcOptions = Readonly<{
  /** Trusted server-side HTTPS endpoint. Never pass a browser-supplied URL. */
  rpcUrl?: string;
  /** Injectable transport for deterministic tests and trusted server adapters. */
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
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

  const timeoutMs = options.timeoutMs ?? TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    return { ok: false, reason: "invalid_configuration" };
  }

  const requestFetch = options.fetch ?? globalThis.fetch;
  if (typeof requestFetch !== "function") return { ok: false, reason: "rpc_unavailable" };

  const deadline = createDeadline(timeoutMs);
  const operation = readEntries(endpoint, encodedKeys, requestFetch, deadline.signal);
  const timeout = new Promise<TestnetContractOpsLedgerEntriesResult>((resolve) => {
    const timer = setTimeout(() => {
      deadline.dispose();
      resolve({ ok: false, reason: "timeout" });
    }, timeoutMs);
    operation.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );
  });

  try {
    const result = await Promise.race([operation, timeout]);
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

async function readEntries(
  endpoint: string,
  keys: readonly string[],
  requestFetch: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<TestnetContractOpsLedgerEntriesResult> {
  const network = await rpcRequest(endpoint, "getNetwork", undefined, requestFetch, signal);
  if (network.status === "error") return { ok: false, reason: network.reason };
  if (!isRecord(network.value) || typeof network.value.passphrase !== "string") {
    return { ok: false, reason: "malformed_response" };
  }
  if (network.value.passphrase !== Networks.TESTNET) {
    return { ok: false, reason: "wrong_network" };
  }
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
  method: "getNetwork" | "getLedgerEntries",
  params: { keys: readonly string[] } | undefined,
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
