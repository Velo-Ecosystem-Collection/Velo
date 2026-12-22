import assert from "node:assert/strict";
import test from "node:test";

import {
  CONTRACT_OPS_FRESHNESS_MS,
  getContractOpsObservationStatus,
  isContractOpsWarningCurrent,
  type ContractOpsObservation,
} from "./contract-ops-observations.ts";

const observedAt = Date.parse("2026-12-18T00:00:00.000Z");
const observation: ContractOpsObservation = {
  liveUntilLedgerSeq: 100,
  observedLedger: 90,
  observedAt,
  wasmHash: "a".repeat(64),
};

test("classifies a successful observation as live until the freshness boundary", () => {
  assert.equal(
    getContractOpsObservationStatus("instance", observation, "success", observedAt),
    "live",
  );
  assert.equal(
    getContractOpsObservationStatus(
      "instance",
      observation,
      "success",
      observedAt + CONTRACT_OPS_FRESHNESS_MS - 1,
    ),
    "live",
  );
  assert.equal(
    getContractOpsObservationStatus(
      "instance",
      observation,
      "success",
      observedAt + CONTRACT_OPS_FRESHNESS_MS,
    ),
    "stale",
  );
});

test("keeps the last good observation historical after a partial or unavailable attempt", () => {
  assert.equal(
    getContractOpsObservationStatus("code", observation, "instance_only", observedAt),
    "unknown",
  );
  assert.equal(
    getContractOpsObservationStatus("instance", observation, "code_only", observedAt),
    "unknown",
  );
  assert.equal(
    getContractOpsObservationStatus("instance", observation, "unavailable", observedAt),
    "unknown",
  );
});

test("classifies unsupported contracts and low TTL at its inclusive boundary", () => {
  assert.equal(
    getContractOpsObservationStatus("code", observation, "unsupported", observedAt),
    "unsupported",
  );
  assert.equal(
    getContractOpsObservationStatus("instance", observation, "success", observedAt, 10),
    "low_ttl",
  );
  assert.equal(
    getContractOpsObservationStatus("instance", observation, "success", observedAt, 9),
    "live",
  );
});

test("shows unknown when an observation has not been recorded", () => {
  assert.equal(
    getContractOpsObservationStatus("instance", undefined, undefined, observedAt),
    "unknown",
  );
});

test("expires a warning at its exclusive current visibility deadline", () => {
  const warning = { state: "active" as const, currentUntil: observedAt + 300_000 };

  assert.equal(isContractOpsWarningCurrent(warning, warning.currentUntil - 1), true);
  assert.equal(isContractOpsWarningCurrent(warning, warning.currentUntil), false);
  assert.equal(isContractOpsWarningCurrent(undefined, observedAt), false);
});

test("ages instance and code warnings out at their own deadlines", () => {
  const instanceWarning = { state: "active" as const, currentUntil: observedAt + 300_000 };
  const codeWarning = { state: "active" as const, currentUntil: observedAt + 420_000 };

  assert.equal(isContractOpsWarningCurrent(instanceWarning, observedAt + 299_999), true);
  assert.equal(isContractOpsWarningCurrent(codeWarning, observedAt + 299_999), true);
  assert.equal(isContractOpsWarningCurrent(instanceWarning, observedAt + 300_000), false);
  assert.equal(isContractOpsWarningCurrent(codeWarning, observedAt + 300_000), true);
  assert.equal(isContractOpsWarningCurrent(codeWarning, observedAt + 420_000), false);
});
