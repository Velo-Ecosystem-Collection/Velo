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

export function trackerWasmHash(target: {
  lastGoodInstance?: ContractOpsObservation;
  lastGoodCode?: ContractOpsObservation;
}): string | null {
  const { lastGoodInstance: instance, lastGoodCode: code } = target;
  for (const entry of [instance, code]) {
    if (
      entry &&
      (!Number.isSafeInteger(entry.observedLedger) ||
        entry.observedLedger <= 0 ||
        !/^[0-9a-f]{64}$/.test(entry.wasmHash))
    ) {
      return null;
    }
  }
  if (!instance) return code?.wasmHash ?? null;
  if (!code || instance.observedLedger > code.observedLedger) return instance.wasmHash;
  if (code.observedLedger > instance.observedLedger) return code.wasmHash;
  return instance.wasmHash === code.wasmHash ? instance.wasmHash : null;
}

export function isFreshExtensionBaseline(
  observation: ContractOpsObservation & { remainingLedgers: number },
  now: number,
): boolean {
  const { liveUntilLedgerSeq, observedLedger, observedAt, remainingLedgers } = observation;
  return (
    Number.isSafeInteger(liveUntilLedgerSeq) &&
    Number.isSafeInteger(observedLedger) &&
    Number.isSafeInteger(observedAt) &&
    liveUntilLedgerSeq <= 0xffff_ffff &&
    observedLedger > 0 &&
    observedAt >= 0 &&
    liveUntilLedgerSeq >= observedLedger &&
    remainingLedgers === liveUntilLedgerSeq - observedLedger &&
    observedAt <= now &&
    now - observedAt < CONTRACT_OPS_FRESHNESS_MS
  );
}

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

export function updateContractOpsWarningEntry(
  slot: ContractOpsWarningSlot | undefined,
  policy: { thresholdLedgers: number | null; revision: number },
  entry: ContractOpsEntry,
  observation: ContractOpsObservation | undefined,
  outcome: ContractOpsAttemptOutcome,
  now: number,
): ContractOpsWarningSlot | undefined {
  if (policy.thresholdLedgers === null) return slot;

  const status = getContractOpsObservationStatus(
    entry,
    observation,
    outcome,
    now,
    policy.thresholdLedgers,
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

  return {
    policyRevision: policy.revision,
    instance: updateContractOpsWarningEntry(
      previous?.instance,
      policy,
      "instance",
      observations.instance,
      observations.outcome,
      now,
    ),
    code: updateContractOpsWarningEntry(
      previous?.code,
      policy,
      "code",
      observations.code,
      observations.outcome,
      now,
    ),
  };
}
