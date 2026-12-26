import { expect, test } from "vitest";

import crons from "../../crons";

test("tracked Testnet TTL checks run every minute with the private checker", () => {
  const job = crons.crons["check tracked Testnet contract TTLs"];

  expect(job).toEqual({
    name: "contract_ops/action:runScheduledChecks",
    args: [{}],
    schedule: { minutes: 1, type: "interval" },
  });
});
