import { describe, expect, test } from "vitest";

import {
  CONTRACT_OPS_FRESHNESS_MS,
  getContractOpsObservationStatus,
  updateContractOpsWarningEvaluation,
  type ContractOpsWarningEvaluation,
  type ContractOpsObservation,
} from "../../contract_ops/observations";

const OBSERVED_AT = 1_797_494_400_000;

function observation(remainingLedgers: number): ContractOpsObservation {
  return {
    liveUntilLedgerSeq: 100 + remainingLedgers,
    observedLedger: 100,
    observedAt: OBSERVED_AT,
    wasmHash: "a".repeat(64),
  };
}

describe("ContractOps TTL classification", () => {
  test("qualifies readings below and equal to the inclusive threshold", () => {
    expect(
      getContractOpsObservationStatus("instance", observation(9), "success", OBSERVED_AT, 10),
    ).toBe("low_ttl");
    expect(
      getContractOpsObservationStatus("instance", observation(10), "success", OBSERVED_AT, 10),
    ).toBe("low_ttl");
  });

  test("keeps readings above the threshold live and disables an omitted threshold", () => {
    expect(
      getContractOpsObservationStatus("instance", observation(11), "success", OBSERVED_AT, 10),
    ).toBe("live");
    expect(
      getContractOpsObservationStatus("instance", observation(0), "success", OBSERVED_AT),
    ).toBe("live");
  });

  test("qualifies a valid zero-remaining reading when the threshold is zero", () => {
    expect(getContractOpsObservationStatus("code", observation(0), "success", OBSERVED_AT, 0)).toBe(
      "low_ttl",
    );
  });

  test("treats an invalid zero live-until ledger as unavailable input", () => {
    const invalidObservation = undefined;
    expect(
      getContractOpsObservationStatus(
        "instance",
        invalidObservation,
        "unavailable",
        OBSERVED_AT,
        0,
      ),
    ).toBe("unknown");
  });

  test("classifies instance and code independently after partial reads", () => {
    expect(
      getContractOpsObservationStatus("instance", observation(1), "instance_only", OBSERVED_AT, 5),
    ).toBe("low_ttl");
    expect(
      getContractOpsObservationStatus("code", observation(1), "instance_only", OBSERVED_AT, 5),
    ).toBe("unknown");
    expect(
      getContractOpsObservationStatus("code", observation(1), "code_only", OBSERVED_AT, 5),
    ).toBe("low_ttl");
    expect(
      getContractOpsObservationStatus("instance", observation(1), "code_only", OBSERVED_AT, 5),
    ).toBe("unknown");
  });

  test("returns unknown after unavailable reads and unsupported for unsupported contracts", () => {
    expect(
      getContractOpsObservationStatus("instance", observation(1), "unavailable", OBSERVED_AT, 5),
    ).toBe("unknown");
    expect(
      getContractOpsObservationStatus("code", observation(1), "unsupported", OBSERVED_AT, 5),
    ).toBe("unsupported");
  });

  test("keeps a verified reading live until the exact five-minute freshness boundary", () => {
    expect(
      getContractOpsObservationStatus(
        "instance",
        observation(1),
        "success",
        OBSERVED_AT + CONTRACT_OPS_FRESHNESS_MS - 1,
        5,
      ),
    ).toBe("low_ttl");
    expect(
      getContractOpsObservationStatus(
        "instance",
        observation(1),
        "success",
        OBSERVED_AT + CONTRACT_OPS_FRESHNESS_MS,
        5,
      ),
    ).toBe("stale");
  });

  test("re-evaluates a fresh reading under the policy revision current at completion", () => {
    const first = updateContractOpsWarningEvaluation(
      undefined,
      { thresholdLedgers: 10, revision: 1 },
      { instance: observation(10), code: undefined, outcome: "success" },
      OBSERVED_AT,
    );
    const revised = updateContractOpsWarningEvaluation(
      first,
      { thresholdLedgers: 20, revision: 2 },
      { instance: observation(10), code: undefined, outcome: "success" },
      OBSERVED_AT + 1,
    );

    expect(revised).toEqual({
      policyRevision: 2,
      instance: {
        policyRevision: 2,
        state: "active",
        firstLowAt: OBSERVED_AT + 1,
        lastLowAt: OBSERVED_AT + 1,
      },
    });
  });

  test("unavailable readings preserve prior warning revision and disabled policies preserve history", () => {
    const previous: ContractOpsWarningEvaluation = {
      policyRevision: 1,
      instance: {
        policyRevision: 1,
        state: "active",
        firstLowAt: OBSERVED_AT,
        lastLowAt: OBSERVED_AT,
      },
    };
    const unavailable = updateContractOpsWarningEvaluation(
      previous,
      { thresholdLedgers: 10, revision: 2 },
      { instance: observation(1), code: undefined, outcome: "unavailable" },
      OBSERVED_AT + 1,
    );

    expect(unavailable).toEqual({ ...previous, policyRevision: 2 });
    expect(
      updateContractOpsWarningEvaluation(
        previous,
        { thresholdLedgers: null, revision: 2 },
        { instance: undefined, code: undefined, outcome: "unavailable" },
        OBSERVED_AT + 1,
      ),
    ).toBe(previous);
  });
});
