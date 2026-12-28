import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

import { deriveContractCodeKey, deriveContractInstanceKey } from "./contract-ops-ledger-keys.ts";
import {
  readTestnetContractOpsLedgerEntries,
  simulateTestnetContractOpsTransaction,
  TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS,
  type TestnetContractOpsRpcFailureReason,
  type TestnetContractOpsRpcOptions,
} from "./contract-ops-rpc.ts";
import { assertValidContractId, assertValidPublicKey } from "./validation.ts";

export const CONTRACT_OPS_EXTENSION_FRESHNESS_MS = 5 * 60 * 1_000;
const MAX_UINT32 = 0xffff_ffff;
const MAX_INT64 = 0x7fff_ffff_ffff_ffffn;

export type TestnetContractOpsExtensionTarget = Readonly<{
  status: "verified";
  network: "testnet";
  sourceAddress: string;
  contractId: string;
  entryKind: "instance" | "code";
  ledgerKeyXdr: string;
  baseline: Readonly<{
    liveUntilLedgerSeq: number;
    observedLedger: number;
    observedAt: number;
    remainingLedgers: number;
    wasmHash: string;
  }>;
}>;

export type TestnetContractOpsExtensionFailureReason =
  | TestnetContractOpsRpcFailureReason
  | "invalid_target"
  | "stale_baseline"
  | "target_not_increased"
  | "entry_expired"
  | "ledger_regression"
  | "invalid_ledger_entries"
  | "account_unavailable"
  | "invalid_sequence"
  | "invalid_network_limit"
  | "target_exceeds_network_limit"
  | "expired_during_build";

export type TestnetContractOpsExtensionSimulationFailureReason =
  | TestnetContractOpsExtensionFailureReason
  | "simulation_failed"
  | "invalid_simulation"
  | "invalid_simulation_fee"
  | "fee_overflow"
  | "transaction_validation_failed"
  | "expired_during_simulation";

export type TestnetContractOpsExtensionResult =
  | Readonly<{ ok: true; unsignedXdr: string; expiresAt: number }>
  | Readonly<{ ok: false; reason: TestnetContractOpsExtensionFailureReason }>;

export type TestnetContractOpsExtensionOptions = TestnetContractOpsRpcOptions &
  Readonly<{ now?: () => number }>;

export type TestnetContractOpsExtensionReview = Readonly<{
  network: "testnet";
  contractId: string;
  entryKind: "instance" | "code";
  sourceAddress: string;
  baseline: TestnetContractOpsExtensionTarget["baseline"];
  extendTo: number;
  simulationLedger: number;
  inclusionFeeStroops: number;
  resourceFeeStroops: string;
  totalFeeStroops: number;
}>;

export type TestnetContractOpsExtensionSimulationResult =
  | Readonly<{
      ok: true;
      unsignedXdr: string;
      preparedHash: string;
      expiresAt: number;
      review: TestnetContractOpsExtensionReview;
    }>
  | Readonly<{ ok: false; reason: TestnetContractOpsExtensionSimulationFailureReason }>;

type BuiltTestnetContractOpsExtensionResult =
  | Readonly<{ ok: true; unsignedXdr: string; expiresAt: number; builtAtLedger: number }>
  | Readonly<{ ok: false; reason: TestnetContractOpsExtensionFailureReason }>;

/** Build an unsigned Testnet transaction that extends exactly one verified ContractOps entry. */
export async function buildTestnetContractOpsExtension(
  target: TestnetContractOpsExtensionTarget,
  extendTo: number,
  options: TestnetContractOpsExtensionOptions = {},
): Promise<TestnetContractOpsExtensionResult> {
  const result = await buildValidatedTestnetContractOpsExtension(target, extendTo, options);
  if (!result.ok) return result;
  return { ok: true, unsignedXdr: result.unsignedXdr, expiresAt: result.expiresAt };
}

/** Simulate and validate an unsigned Testnet extension before exposing wallet review data. */
export async function simulateTestnetContractOpsExtension(
  target: TestnetContractOpsExtensionTarget,
  extendTo: number,
  options: TestnetContractOpsExtensionOptions = {},
): Promise<TestnetContractOpsExtensionSimulationResult> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? TESTNET_CONTRACT_OPS_RPC_TIMEOUT_MS;
  const rpcOptions = { ...options, timeoutMs };
  const built = await buildValidatedTestnetContractOpsExtension(target, extendTo, rpcOptions);
  if (!built.ok) return built;

  const remainingTimeoutMs = timeoutMs - (Date.now() - startedAt);
  if (remainingTimeoutMs <= 0) {
    return { ok: false, reason: "timeout" };
  }

  const simulation = await simulateTestnetContractOpsTransaction(built.unsignedXdr, {
    ...rpcOptions,
    timeoutMs: remainingTimeoutMs,
  });
  if (!simulation.ok) return simulation;
  if (
    simulation.latestLedger < built.builtAtLedger ||
    simulation.latestLedger < target.baseline.observedLedger
  ) {
    return { ok: false, reason: "ledger_regression" };
  }
  if (simulation.latestLedger >= target.baseline.liveUntilLedgerSeq) {
    return { ok: false, reason: "entry_expired" };
  }
  if (simulation.hasRestorePreamble) return { ok: false, reason: "invalid_simulation" };

  const resourceFee = parseResourceFee(simulation.minResourceFee);
  if (!resourceFee.ok) return resourceFee;

  let simulatedData: xdr.SorobanTransactionData;
  try {
    simulatedData = xdr.SorobanTransactionData.fromXDR(simulation.transactionDataXdr, "base64");
    if (simulatedData.toXDR("base64") !== simulation.transactionDataXdr) {
      return { ok: false, reason: "invalid_simulation" };
    }
  } catch {
    return { ok: false, reason: "invalid_simulation" };
  }
  if (!hasExactExtensionFootprint(simulatedData, target)) {
    return { ok: false, reason: "invalid_simulation" };
  }
  if (simulatedData.resourceFee().toString() !== resourceFee.value.toString()) {
    return { ok: false, reason: "invalid_simulation_fee" };
  }

  const inclusionFee = BigInt(BASE_FEE);
  const totalFee = inclusionFee + resourceFee.value;
  if (totalFee > BigInt(MAX_UINT32)) return { ok: false, reason: "fee_overflow" };

  const now = options.now ?? Date.now;
  const expiresAt = Math.floor(built.expiresAt / 1_000) * 1_000;
  if (expiresAt <= Math.floor(now() / 1_000) * 1_000) {
    return { ok: false, reason: "expired_during_simulation" };
  }

  let transaction: Transaction;
  try {
    const unsignedTransaction = new Transaction(built.unsignedXdr, Networks.TESTNET);
    transaction = TransactionBuilder.cloneFrom(unsignedTransaction, {
      fee: BASE_FEE,
      sorobanData: simulatedData,
      networkPassphrase: Networks.TESTNET,
    }).build();
  } catch {
    return { ok: false, reason: "transaction_validation_failed" };
  }
  if (!isValidPreparedExtension(transaction, target, extendTo, built, simulatedData, totalFee)) {
    return { ok: false, reason: "transaction_validation_failed" };
  }

  return {
    ok: true,
    unsignedXdr: transaction.toXDR(),
    preparedHash: transaction.hash().toString("hex"),
    expiresAt,
    review: {
      network: "testnet",
      contractId: assertValidContractId(target.contractId),
      entryKind: target.entryKind,
      sourceAddress: assertValidPublicKey(target.sourceAddress),
      baseline: target.baseline,
      extendTo,
      simulationLedger: simulation.latestLedger,
      inclusionFeeStroops: Number(inclusionFee),
      resourceFeeStroops: resourceFee.value.toString(),
      totalFeeStroops: Number(totalFee),
    },
  };
}

/** Read a classic account's exact sequence through the bounded Testnet ledger reader. */
export async function readTestnetContractOpsAccountSequence(
  sourceAddress: string,
  options: TestnetContractOpsExtensionOptions = {},
): Promise<
  | Readonly<{ ok: true; latestLedger: number; sequence: string }>
  | Readonly<{ ok: false; reason: TestnetContractOpsExtensionFailureReason }>
> {
  let accountKey: xdr.LedgerKey;
  try {
    const canonicalAddress = assertValidPublicKey(sourceAddress);
    accountKey = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({
        accountId: Keypair.fromPublicKey(canonicalAddress).xdrAccountId(),
      }),
    );
  } catch {
    return { ok: false, reason: "invalid_target" };
  }

  const ledger = await readTestnetContractOpsLedgerEntries([accountKey], options);
  if (!ledger.ok) return { ok: false, reason: ledger.reason };
  const accountRow = findUniqueEntry(ledger.entries, accountKey.toXDR("base64"));
  if (!accountRow) return { ok: false, reason: "account_unavailable" };

  try {
    const account = xdr.LedgerEntryData.fromXDR(accountRow.xdr, "base64");
    if (
      account.switch().name !== "account" ||
      account.account().accountId().toXDR("hex") !== accountKey.account().accountId().toXDR("hex")
    ) {
      return { ok: false, reason: "account_unavailable" };
    }
    const sequence = account.account().seqNum().toString();
    if (!/^(?:0|[1-9][0-9]*)$/.test(sequence) || BigInt(sequence) >= MAX_INT64) {
      return { ok: false, reason: "invalid_sequence" };
    }
    return { ok: true, latestLedger: ledger.latestLedger, sequence };
  } catch {
    return { ok: false, reason: "account_unavailable" };
  }
}

async function buildValidatedTestnetContractOpsExtension(
  target: TestnetContractOpsExtensionTarget,
  extendTo: number,
  options: TestnetContractOpsExtensionOptions = {},
): Promise<BuiltTestnetContractOpsExtensionResult> {
  const now = options.now ?? Date.now;
  const initialNow = now();
  const validated = validateTarget(target, extendTo, initialNow);
  if (!validated.ok) return validated;

  const accountKey = xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(validated.sourceAddress).xdrAccountId(),
    }),
  );
  const archivalKey = xdr.LedgerKey.configSetting(
    new xdr.LedgerKeyConfigSetting({
      configSettingId: xdr.ConfigSettingId.configSettingStateArchival(),
    }),
  );
  const ledger = await readTestnetContractOpsLedgerEntries([accountKey, archivalKey], options);
  if (!ledger.ok) return { ok: false, reason: ledger.reason };
  if (ledger.latestLedger < validated.baseline.observedLedger) {
    return { ok: false, reason: "ledger_regression" };
  }
  if (ledger.latestLedger >= validated.baseline.liveUntilLedgerSeq) {
    return { ok: false, reason: "entry_expired" };
  }

  const accountRow = findUniqueEntry(ledger.entries, accountKey.toXDR("base64"));
  const archivalRow = findUniqueEntry(ledger.entries, archivalKey.toXDR("base64"));
  if (!accountRow || !archivalRow) return { ok: false, reason: "invalid_ledger_entries" };

  let sequence: bigint;
  let maxEntryTtl: number;
  try {
    const accountEntry = xdr.LedgerEntryData.fromXDR(accountRow.xdr, "base64");
    if (
      accountEntry.switch().name !== "account" ||
      accountEntry.account().accountId().toXDR("hex") !==
        accountKey.account().accountId().toXDR("hex")
    ) {
      return { ok: false, reason: "account_unavailable" };
    }

    const sequenceString = accountEntry.account().seqNum().toString();
    if (!/^(?:0|[1-9][0-9]*)$/.test(sequenceString)) {
      return { ok: false, reason: "invalid_sequence" };
    }
    sequence = BigInt(sequenceString);
    if (sequence >= MAX_INT64) return { ok: false, reason: "invalid_sequence" };

    const archivalEntry = xdr.LedgerEntryData.fromXDR(archivalRow.xdr, "base64");
    if (archivalEntry.switch().name !== "configSetting") {
      return { ok: false, reason: "invalid_ledger_entries" };
    }
    const configSetting = archivalEntry.configSetting();
    if (configSetting.switch().name !== "configSettingStateArchival") {
      return { ok: false, reason: "invalid_ledger_entries" };
    }
    maxEntryTtl = configSetting.stateArchivalSettings().maxEntryTtl();
  } catch {
    return { ok: false, reason: "invalid_ledger_entries" };
  }

  if (!Number.isSafeInteger(maxEntryTtl) || maxEntryTtl < 2 || maxEntryTtl > MAX_UINT32) {
    return { ok: false, reason: "invalid_network_limit" };
  }
  if (extendTo > maxEntryTtl - 1) {
    return { ok: false, reason: "target_exceeds_network_limit" };
  }

  const expiresAt = validated.baseline.observedAt + CONTRACT_OPS_EXTENSION_FRESHNESS_MS;
  const maxTime = Math.floor(expiresAt / 1_000);
  if (!Number.isSafeInteger(maxTime) || maxTime <= Math.floor(now() / 1_000)) {
    return { ok: false, reason: "expired_during_build" };
  }

  try {
    const transaction = new TransactionBuilder(
      new Account(validated.sourceAddress, sequence.toString()),
      { fee: BASE_FEE, networkPassphrase: Networks.TESTNET },
    )
      .setTimebounds(0, maxTime)
      .setSorobanData(new SorobanDataBuilder().setFootprint([validated.ledgerKey], []).build())
      .addOperation(Operation.extendFootprintTtl({ extendTo }))
      .build();
    return {
      ok: true,
      unsignedXdr: transaction.toXDR(),
      expiresAt: maxTime * 1_000,
      builtAtLedger: ledger.latestLedger,
    };
  } catch {
    return { ok: false, reason: "invalid_target" };
  }
}

function validateTarget(
  target: TestnetContractOpsExtensionTarget,
  extendTo: number,
  now: number,
):
  | Readonly<{
      ok: true;
      sourceAddress: string;
      ledgerKey: xdr.LedgerKey;
      baseline: TestnetContractOpsExtensionTarget["baseline"];
    }>
  | Readonly<{ ok: false; reason: TestnetContractOpsExtensionFailureReason }> {
  if (
    !Number.isSafeInteger(extendTo) ||
    extendTo < 1 ||
    extendTo > MAX_UINT32 ||
    !target ||
    typeof target !== "object" ||
    !target.baseline ||
    typeof target.baseline !== "object" ||
    target.status !== "verified" ||
    target.network !== "testnet" ||
    (target.entryKind !== "instance" && target.entryKind !== "code")
  ) {
    return { ok: false, reason: "invalid_target" };
  }

  let sourceAddress: string;
  let contractId: string;
  let ledgerKey: xdr.LedgerKey;
  try {
    sourceAddress = assertValidPublicKey(target.sourceAddress);
    contractId = assertValidContractId(target.contractId);
    ledgerKey =
      target.entryKind === "instance"
        ? deriveContractInstanceKey(contractId)
        : deriveContractCodeKey(target.baseline.wasmHash);
    if (ledgerKey.toXDR("base64") !== target.ledgerKeyXdr) {
      return { ok: false, reason: "invalid_target" };
    }
  } catch {
    return { ok: false, reason: "invalid_target" };
  }

  const baseline = target.baseline;
  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(baseline.liveUntilLedgerSeq) ||
    !Number.isSafeInteger(baseline.observedLedger) ||
    !Number.isSafeInteger(baseline.observedAt) ||
    !Number.isSafeInteger(baseline.remainingLedgers) ||
    baseline.observedLedger < 1 ||
    baseline.liveUntilLedgerSeq < baseline.observedLedger ||
    baseline.liveUntilLedgerSeq > MAX_UINT32 ||
    baseline.remainingLedgers !== baseline.liveUntilLedgerSeq - baseline.observedLedger ||
    typeof baseline.wasmHash !== "string" ||
    !/^[0-9a-f]{64}$/i.test(baseline.wasmHash) ||
    baseline.observedAt < 0 ||
    baseline.observedAt > now ||
    now - baseline.observedAt >= CONTRACT_OPS_EXTENSION_FRESHNESS_MS
  ) {
    return { ok: false, reason: "stale_baseline" };
  }
  if (extendTo <= baseline.remainingLedgers) {
    return { ok: false, reason: "target_not_increased" };
  }
  return { ok: true, sourceAddress, ledgerKey, baseline };
}

function parseResourceFee(
  value: string,
): { ok: true; value: bigint } | { ok: false; reason: "invalid_simulation_fee" } {
  if (value.length > 19 || !/^[1-9][0-9]*$/.test(value)) {
    return { ok: false, reason: "invalid_simulation_fee" };
  }
  try {
    const fee = BigInt(value);
    if (fee > MAX_INT64) return { ok: false, reason: "invalid_simulation_fee" };
    return { ok: true, value: fee };
  } catch {
    return { ok: false, reason: "invalid_simulation_fee" };
  }
}

function hasExactExtensionFootprint(
  data: xdr.SorobanTransactionData,
  target: TestnetContractOpsExtensionTarget,
): boolean {
  try {
    const expectedKey =
      target.entryKind === "instance"
        ? deriveContractInstanceKey(target.contractId)
        : deriveContractCodeKey(target.baseline.wasmHash);
    const footprint = data.resources().footprint();
    if (footprint.readOnly().length !== 1 || footprint.readWrite().length !== 0) return false;
    if (footprint.readOnly()[0]?.toXDR("base64") !== expectedKey.toXDR("base64")) return false;

    const extension = data.ext();
    return (
      extension.switch() === 0 || extension.resourceExt().archivedSorobanEntries().length === 0
    );
  } catch {
    return false;
  }
}

function isValidPreparedExtension(
  transaction: Transaction,
  target: TestnetContractOpsExtensionTarget,
  extendTo: number,
  built: Extract<BuiltTestnetContractOpsExtensionResult, { ok: true }>,
  simulatedData: xdr.SorobanTransactionData,
  expectedFee: bigint,
): boolean {
  try {
    const envelope = xdr.TransactionEnvelope.fromXDR(transaction.toXDR(), "base64");
    if (envelope.switch().name !== "envelopeTypeTx") return false;
    const v1 = envelope.v1();
    const tx = v1.tx();
    if (v1.signatures().length !== 0) return false;
    if (transaction.networkPassphrase !== Networks.TESTNET) return false;
    if (transaction.source !== assertValidPublicKey(target.sourceAddress)) return false;
    if (transaction.sequence !== new Transaction(built.unsignedXdr, Networks.TESTNET).sequence) {
      return false;
    }
    if (transaction.fee !== expectedFee.toString()) return false;
    if (
      transaction.timeBounds?.minTime !== "0" ||
      transaction.timeBounds.maxTime !== Math.floor(built.expiresAt / 1_000).toString()
    ) {
      return false;
    }
    if (tx.memo().switch().name !== "memoNone") return false;
    if (tx.operations().length !== 1) return false;

    const operation = tx.operations()[0];
    if (!operation) return false;
    const operationSource = operation.sourceAccount();
    if (operationSource !== undefined && operationSource !== null) return false;
    if (
      operation.body().switch().name !== "extendFootprintTtl" ||
      operation.body().extendFootprintTtlOp().extendTo() !== extendTo
    ) {
      return false;
    }

    const sorobanData = tx.ext().sorobanData();
    return sorobanData.toXDR("base64") === simulatedData.toXDR("base64");
  } catch {
    return false;
  }
}

function findUniqueEntry(
  entries: readonly unknown[],
  expectedKey: string,
): { xdr: string } | undefined {
  let match: { xdr: string } | undefined;
  for (const entry of entries) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("key" in entry) ||
      entry.key !== expectedKey
    ) {
      continue;
    }
    if (!("xdr" in entry) || typeof entry.xdr !== "string" || match !== undefined) {
      return undefined;
    }
    match = { xdr: entry.xdr };
  }
  return match;
}
