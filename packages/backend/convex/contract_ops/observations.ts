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

export type ContractOpsWarningSlot = {
  policyRevision: number;
  state: "active" | "suspended" | "resolved";
  firstLowAt: number;
  lastLowAt: number;
  suspendedAt?: number;
  resolvedAt?: number;
};

export type ContractOpsWarningEvaluation = {
  policyRevision: number;
  instance?: ContractOpsWarningSlot;
  code?: ContractOpsWarningSlot;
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

export function updateContractOpsWarningEvaluation(
  previous: ContractOpsWarningEvaluation | undefined,
  policy: { thresholdLedgers: number | null; revision: number },
  observations: {
    instance: ContractOpsObservation | undefined;
    code: ContractOpsObservation | undefined;
    outcome: ContractOpsAttemptOutcome;
  },
  now: number,
): ContractOpsWarningEvaluation | undefined {
  if (policy.thresholdLedgers === null) return previous;
  const thresholdLedgers: number = policy.thresholdLedgers;

  function updateEntry(
    entry: ContractOpsEntry,
    observation: ContractOpsObservation | undefined,
    slot: ContractOpsWarningSlot | undefined,
  ): ContractOpsWarningSlot | undefined {
    const status = getContractOpsObservationStatus(
      entry,
      observation,
      observations.outcome,
      now,
      thresholdLedgers,
    );
    const sameRevision = slot?.policyRevision === policy.revision;

    if (status === "low_ttl") {
      if (sameRevision && slot.state !== "resolved") {
        return {
          ...slot,
          state: "active",
          lastLowAt: now,
          suspendedAt: undefined,
          resolvedAt: undefined,
        };
      }
      return {
        policyRevision: policy.revision,
        state: "active",
        firstLowAt: now,
        lastLowAt: now,
      };
    }

    if (status === "live") {
      if (sameRevision && (slot.state === "active" || slot.state === "suspended")) {
        return { ...slot, state: "resolved", resolvedAt: now, suspendedAt: undefined };
      }
      return slot;
    }

    if (sameRevision && slot.state === "active") {
      return { ...slot, state: "suspended", suspendedAt: now };
    }
    return slot;
  }

  return {
    policyRevision: policy.revision,
    instance: updateEntry("instance", observations.instance, previous?.instance),
    code: updateEntry("code", observations.code, previous?.code),
  };
}
