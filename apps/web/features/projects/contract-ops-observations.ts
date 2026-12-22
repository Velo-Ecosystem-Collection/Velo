export {
  CONTRACT_OPS_FRESHNESS_MS,
  getContractOpsObservationStatus,
  type ContractOpsAttemptOutcome,
  type ContractOpsEntry,
  type ContractOpsObservation,
  type ContractOpsObservationStatus,
} from "@repo/backend/convex/contract_ops/observations.ts";

export function formatContractOpsObservedAt(observedAt: number): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(observedAt);
}
