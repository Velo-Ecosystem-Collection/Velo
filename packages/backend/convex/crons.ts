import { cronJobs, makeFunctionReference } from "convex/server";

import { internal } from "./_generated/api";

const crons = cronJobs();
const drainPaymentReconciliation = makeFunctionReference<"action">(
  "payment_reconciliation_jobs/actions:drain",
);
const exportTelemetry = makeFunctionReference<"action">("telemetry_outbox/actions:exportBatch");
const expireTelemetry = makeFunctionReference<"mutation">("telemetry_outbox/mutations:expire");
const captureTelemetryGauges = makeFunctionReference<"mutation">("telemetry_outbox/gauges:capture");
const expireJourneyStages = makeFunctionReference<"mutation">("journey_stages/mutations:expire");
const expirePlaygroundExecutions = makeFunctionReference<"mutation">(
  "playground_projects/mutations:expireExecutions",
);
const expireGasLogs = makeFunctionReference<"mutation">("gas/retention:expireLogs");
const recoverGasExecution = makeFunctionReference<"mutation">("gas/execution:recoverAbandoned");
const reconcileGasExecution = makeFunctionReference<"action">(
  "gas/reconciliation_action:reconcileDue",
);
const recoverBillingReservations = makeFunctionReference<"mutation">(
  "billing/mutations:recoverExpiredReservations",
);
const expireBillingCreditLots = makeFunctionReference<"mutation">(
  "billing/mutations:expireCreditLots",
);
const reconcileBilling = makeFunctionReference<"mutation">("billing/reconciliation:run");
const replayBilling = makeFunctionReference<"mutation">("billing/reconciliation:runDailyReplay");
const SCHEDULED_WORKER_PAGE_SIZE = 25;

crons.interval(
  "poll recent contract events",
  { minutes: 1 },
  internal.contractEventPolling.pollScheduled,
  {},
);

crons.interval(
  "check tracked Testnet contract TTLs",
  { minutes: 1 },
  internal.contract_ops.action.runScheduledChecks,
  {},
);

crons.interval("export bounded telemetry outbox", { minutes: 1 }, exportTelemetry, { limit: 100 });
crons.interval("expire telemetry diagnostics", { hours: 1 }, expireTelemetry, { limit: 100 });
crons.interval("capture bounded telemetry gauges", { minutes: 1 }, captureTelemetryGauges, {});
crons.interval("expire safe journey stages", { hours: 1 }, expireJourneyStages, { limit: 100 });
crons.interval("expire project playground history", { hours: 1 }, expirePlaygroundExecutions, {
  limit: 100,
});
crons.interval("expire retained gas logs", { hours: 1 }, expireGasLogs, { limit: 100 });
crons.interval("recover abandoned Gas executions", { minutes: 1 }, recoverGasExecution, {
  limit: SCHEDULED_WORKER_PAGE_SIZE,
});
crons.interval("reconcile pending Gas FeeBumps", { minutes: 1 }, reconcileGasExecution, {
  limit: SCHEDULED_WORKER_PAGE_SIZE,
});
crons.interval("recover expired billing reservations", { minutes: 5 }, recoverBillingReservations, {
  limit: SCHEDULED_WORKER_PAGE_SIZE,
});
crons.interval("expire billing credit lots", { minutes: 5 }, expireBillingCreditLots, {
  limit: SCHEDULED_WORKER_PAGE_SIZE,
});
crons.interval("reconcile sandbox billing", { minutes: 5 }, reconcileBilling, {
  limit: SCHEDULED_WORKER_PAGE_SIZE,
});
crons.cron("verify daily commercial ledger replay", "0 0 * * *", replayBilling, {
  limit: SCHEDULED_WORKER_PAGE_SIZE,
});

crons.interval("drain payment reconciliation jobs", { minutes: 1 }, drainPaymentReconciliation, {
  limit: SCHEDULED_WORKER_PAGE_SIZE,
});

crons.interval(
  "poll pay access events",
  { minutes: 1 },
  internal.payAccessSync.syncPayAccessEvents,
  {},
);

export default crons;
