export {
  CONTRACT_OPS_FRESHNESS_MS,
  getContractOpsObservationStatus,
  type ContractOpsAttemptOutcome,
  type ContractOpsEntry,
  type ContractOpsObservation,
  type ContractOpsObservationStatus,
} from "@repo/backend/convex/contract_ops/observations.ts";

export type ContractOpsWarning = {
  state: "active";
  currentUntil: number;
};

export function isContractOpsWarningCurrent(
  warning: ContractOpsWarning | undefined,
  now: number,
): boolean {
  return warning?.state === "active" && now < warning.currentUntil;
}

export function formatContractOpsObservedAt(observedAt: number): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(observedAt);
}
