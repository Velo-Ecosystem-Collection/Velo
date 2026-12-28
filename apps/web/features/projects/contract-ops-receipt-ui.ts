import type { api } from "@repo/backend/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

export type ContractOpsExtensionReceipt = FunctionReturnType<
  typeof api.contract_ops.query.listExtensionReceiptsByProject
>["page"][number];

export type ContractOpsReceiptDisplayStatus =
  | "pending"
  | "duplicate"
  | "unknown"
  | "failed"
  | "rejected"
  | "not_sent"
  | "awaiting_verification"
  | "verified";

export type ContractOpsReceiptRecoveryKind = "status" | "verification";

export function getContractOpsReceiptDisplayStatus(
  receipt: Pick<
    ContractOpsExtensionReceipt,
    "status" | "baseline" | "inclusionLedger" | "verifiedObservation"
  >,
): ContractOpsReceiptDisplayStatus {
  if (receipt.status === "confirmed") {
    const observation = receipt.verifiedObservation;
    const verified =
      receipt.inclusionLedger !== undefined &&
      observation !== undefined &&
      observation.observedLedger >= receipt.inclusionLedger &&
      observation.liveUntilLedgerSeq > receipt.baseline.liveUntilLedgerSeq &&
      observation.wasmHash === receipt.baseline.wasmHash;

    return verified ? "verified" : "awaiting_verification";
  }

  return receipt.status;
}

export function getContractOpsReceiptRecoveryKind(
  status: ContractOpsReceiptDisplayStatus,
): ContractOpsReceiptRecoveryKind | null {
  if (status === "pending" || status === "duplicate" || status === "unknown") return "status";
  if (status === "awaiting_verification") return "verification";
  return null;
}

export function formatContractOpsReceiptDate(timestamp: number): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(timestamp);
}
