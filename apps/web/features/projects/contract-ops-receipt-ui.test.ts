import assert from "node:assert/strict";
import test from "node:test";

import { isContractOpsWarningCurrent } from "./contract-ops-observations.ts";
import {
  getContractOpsReceiptDisplayStatus,
  getContractOpsReceiptRecoveryKind,
} from "./contract-ops-receipt-ui.ts";
import { getTestnetTransactionExplorerUrl } from "./testnet-explorer.ts";

const baseline = {
  liveUntilLedgerSeq: 1_000,
  observedLedger: 100,
  observedAt: 1_000,
  remainingLedgers: 900,
  wasmHash: "a".repeat(64),
};

function receipt(status: "pending" | "duplicate" | "failed" | "rejected" | "unknown" | "not_sent") {
  return { status, baseline } as const;
}

test("maps unresolved and terminal saved outcomes to their receipt states", () => {
  assert.equal(getContractOpsReceiptDisplayStatus(receipt("pending")), "pending");
  assert.equal(getContractOpsReceiptDisplayStatus(receipt("duplicate")), "duplicate");
  assert.equal(getContractOpsReceiptDisplayStatus(receipt("unknown")), "unknown");
  assert.equal(getContractOpsReceiptDisplayStatus(receipt("failed")), "failed");
  assert.equal(getContractOpsReceiptDisplayStatus(receipt("rejected")), "rejected");
  assert.equal(getContractOpsReceiptDisplayStatus(receipt("not_sent")), "not_sent");
});

test("requires a confirmed receipt, inclusion-floor read, matching WASM, and increased TTL", () => {
  const confirmed = {
    status: "confirmed" as const,
    baseline,
    inclusionLedger: 110,
    verifiedObservation: {
      ...baseline,
      liveUntilLedgerSeq: 1_250,
      observedLedger: 111,
      observedAt: 2_000,
      remainingLedgers: 1_139,
    },
  };
  assert.equal(getContractOpsReceiptDisplayStatus(confirmed), "verified");
  assert.equal(
    getContractOpsReceiptDisplayStatus({ ...confirmed, inclusionLedger: undefined }),
    "awaiting_verification",
  );
  assert.equal(
    getContractOpsReceiptDisplayStatus({ ...confirmed, verifiedObservation: undefined }),
    "awaiting_verification",
  );
  assert.equal(
    getContractOpsReceiptDisplayStatus({
      ...confirmed,
      verifiedObservation: { ...confirmed.verifiedObservation, observedLedger: 109 },
    }),
    "awaiting_verification",
  );
  assert.equal(
    getContractOpsReceiptDisplayStatus({
      ...confirmed,
      verifiedObservation: {
        ...confirmed.verifiedObservation,
        liveUntilLedgerSeq: baseline.liveUntilLedgerSeq,
      },
    }),
    "awaiting_verification",
  );
  assert.equal(
    getContractOpsReceiptDisplayStatus({
      ...confirmed,
      verifiedObservation: { ...confirmed.verifiedObservation, wasmHash: "b".repeat(64) },
    }),
    "awaiting_verification",
  );
});

test("a verified increase can coexist with a current low-TTL warning", () => {
  const verified = {
    status: "confirmed" as const,
    baseline,
    inclusionLedger: 110,
    verifiedObservation: {
      ...baseline,
      liveUntilLedgerSeq: 1_100,
      observedLedger: 111,
      observedAt: 2_000,
      remainingLedgers: 989,
    },
  };
  assert.equal(getContractOpsReceiptDisplayStatus(verified), "verified");
  assert.equal(isContractOpsWarningCurrent({ state: "active", currentUntil: 3_000 }, 2_000), true);
});

test("offers recovery only for unresolved receipts and confirmed receipts awaiting TTL evidence", () => {
  assert.equal(getContractOpsReceiptRecoveryKind("pending"), "status");
  assert.equal(getContractOpsReceiptRecoveryKind("duplicate"), "status");
  assert.equal(getContractOpsReceiptRecoveryKind("unknown"), "status");
  assert.equal(getContractOpsReceiptRecoveryKind("awaiting_verification"), "verification");
  assert.equal(getContractOpsReceiptRecoveryKind("failed"), null);
  assert.equal(getContractOpsReceiptRecoveryKind("rejected"), null);
  assert.equal(getContractOpsReceiptRecoveryKind("not_sent"), null);
  assert.equal(getContractOpsReceiptRecoveryKind("verified"), null);
});

test("builds Testnet explorer links only for 64-character hexadecimal hashes", () => {
  const hash = "a".repeat(64);
  assert.equal(
    getTestnetTransactionExplorerUrl(hash),
    `https://stellar.expert/explorer/testnet/tx/${hash}`,
  );
  assert.equal(getTestnetTransactionExplorerUrl("A".repeat(64))?.endsWith("A".repeat(64)), true);
  assert.equal(getTestnetTransactionExplorerUrl("a".repeat(63)), null);
  assert.equal(getTestnetTransactionExplorerUrl("g".repeat(64)), null);
  assert.equal(getTestnetTransactionExplorerUrl(`0x${hash}`), null);
});
