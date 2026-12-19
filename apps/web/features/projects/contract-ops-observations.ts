export const CONTRACT_OPS_FRESHNESS_MS = 5 * 60 * 1_000;

export type ContractOpsEntry = "instance" | "code";
export type ContractOpsAttemptOutcome =
  | "success"
  | "instance_only"
  | "code_only"
  | "unavailable"
  | "unsupported";

export type ContractOpsObservation = {
  liveUntilLedgerSeq: number;
  observedLedger: number;
  observedAt: number;
  wasmHash: string;
};

export type ContractOpsObservationStatus = "live" | "stale" | "unknown" | "unsupported" | "low_ttl";

export function getContractOpsObservationStatus(
  entry: ContractOpsEntry,
  observation: ContractOpsObservation | undefined,
  outcome: ContractOpsAttemptOutcome | undefined,
  now: number,
  lowTtlThreshold?: number,
): ContractOpsObservationStatus {
  if (outcome === "unsupported") return "unsupported";
  if (!observation) return "unknown";

  const observedInLatestAttempt =
    outcome === "success" || outcome === (entry === "instance" ? "instance_only" : "code_only");
  if (!observedInLatestAttempt) return "unknown";
  if (now - observation.observedAt >= CONTRACT_OPS_FRESHNESS_MS) return "stale";
  if (
    lowTtlThreshold !== undefined &&
    observation.liveUntilLedgerSeq - observation.observedLedger <= lowTtlThreshold
  ) {
    return "low_ttl";
  }
  return "live";
}

export function formatContractOpsObservedAt(observedAt: number): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(observedAt);
}
