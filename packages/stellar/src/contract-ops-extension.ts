import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

import { deriveContractCodeKey, deriveContractInstanceKey } from "./contract-ops-ledger-keys.ts";
import {
  readTestnetContractOpsLedgerEntries,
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

export type TestnetContractOpsExtensionResult =
  | Readonly<{ ok: true; unsignedXdr: string; expiresAt: number }>
  | Readonly<{ ok: false; reason: TestnetContractOpsExtensionFailureReason }>;

export type TestnetContractOpsExtensionOptions = TestnetContractOpsRpcOptions &
  Readonly<{ now?: () => number }>;

/** Build an unsigned Testnet transaction that extends exactly one verified ContractOps entry. */
export async function buildTestnetContractOpsExtension(
  target: TestnetContractOpsExtensionTarget,
  extendTo: number,
  options: TestnetContractOpsExtensionOptions = {},
): Promise<TestnetContractOpsExtensionResult> {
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
    return { ok: true, unsignedXdr: transaction.toXDR(), expiresAt: maxTime * 1_000 };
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
