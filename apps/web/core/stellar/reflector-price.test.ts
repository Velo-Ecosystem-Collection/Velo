import assert from "node:assert/strict";
import test from "node:test";

import {
  formatReflectorCapUsd,
  formatReflectorTimestamp,
  parseReflectorPriceQuote,
} from "./reflector-price.ts";

test("parses fresh Reflector prices from Soroban values and API responses", () => {
  assert.deepEqual(
    parseReflectorPriceQuote({ price: 50_000_000_000_000n, timestamp: 9_100n }, 10_000),
    { price: "50000000000000", timestamp: 9_100 },
  );
  assert.deepEqual(
    parseReflectorPriceQuote({ price: "50000000000000", timestamp: 9_100 }, 10_000),
    { price: "50000000000000", timestamp: 9_100 },
  );
});

test("rejects stale, future, zero, and malformed Reflector prices", () => {
  assert.throws(() =>
    parseReflectorPriceQuote({ price: "50000000000000", timestamp: 9_099 }, 10_000),
  );
  assert.throws(() =>
    parseReflectorPriceQuote({ price: "50000000000000", timestamp: 10_001 }, 10_000),
  );
  assert.throws(() => parseReflectorPriceQuote({ price: "0", timestamp: 10_000 }, 10_000));
  assert.throws(() =>
    parseReflectorPriceQuote({ price: "not-a-price", timestamp: 10_000 }, 10_000),
  );
});

test("converts the XLM cap to USD and rounds to the nearest cent", () => {
  assert.equal(
    formatReflectorCapUsd("200000000", {
      price: "50000000000000",
      timestamp: 10_000,
    }),
    "$10.00",
  );
  assert.equal(
    formatReflectorCapUsd("10000000", {
      price: "123500000000000",
      timestamp: 10_000,
    }),
    "$1.24",
  );
  assert.equal(
    formatReflectorCapUsd("10000000", {
      price: "50000000000000",
      timestamp: 10_000,
    }),
    "$0.50",
  );
  assert.equal(formatReflectorCapUsd(null, { price: "1", timestamp: 10_000 }), null);
  assert.equal(formatReflectorCapUsd("invalid", { price: "1", timestamp: 10_000 }), null);
});

test("formats the oracle quote timestamp in UTC", () => {
  assert.equal(formatReflectorTimestamp(1_797_786_300), "2026-12-20 17:05:00 UTC");
});
