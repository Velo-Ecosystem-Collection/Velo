#!/usr/bin/env node

import {
  deriveContractCodeKey,
  deriveContractInstanceKey,
} from "../src/contract-ops-ledger-keys.ts";
import {
  readTestnetContractOpsTtl,
  type TestnetContractOpsTtlObservation,
} from "../src/contract-ops-rpc.ts";

type SmokeOptions = {
  fetch?: typeof globalThis.fetch;
  readTtl?: typeof readTestnetContractOpsTtl;
};

type SmokeObservationReport = {
  key: string;
  liveUntilLedgerSeq: number;
  observedLedger: number;
  remainingLedgers: number;
  observedAt: string;
};

type SmokeReport = {
  schemaVersion: 1;
  network: "testnet";
  contractId: string;
  outcome: string;
  error?: string;
  entries: Partial<Record<"instance" | "code", SmokeObservationReport>>;
};

type SmokeRunResult = {
  exitCode: 0 | 1 | 2;
  report: SmokeReport | null;
  error?: string;
};

export async function runContractOpsSmoke(
  contractId: string,
  options: SmokeOptions = {},
): Promise<SmokeRunResult> {
  try {
    deriveContractInstanceKey(contractId);
  } catch {
    return {
      exitCode: 2,
      report: null,
      error: "Provide one checksum-valid Stellar contract ID.",
    };
  }

  const result = await (options.readTtl ?? readTestnetContractOpsTtl)(contractId, {
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });

  if (!result.ok) {
    return {
      exitCode: 1,
      report: {
        schemaVersion: 1,
        network: "testnet",
        contractId,
        outcome: "unavailable",
        error: result.reason,
        entries: {},
      },
    };
  }

  const entries: SmokeReport["entries"] = {};
  if (result.instance) {
    const instanceKey = deriveContractInstanceKey(contractId);
    entries.instance = observationReport(instanceKey, result.instance);
  }
  if (result.code) {
    const codeKey = deriveContractCodeKey(result.code.wasmHash);
    entries.code = observationReport(codeKey, result.code);
  }

  return {
    exitCode: result.outcome === "success" ? 0 : 1,
    report: {
      schemaVersion: 1,
      network: "testnet",
      contractId,
      outcome: result.outcome,
      entries,
    },
  };
}

function observationReport(
  key: ReturnType<typeof deriveContractInstanceKey>,
  observation: TestnetContractOpsTtlObservation,
) {
  return {
    key: key.toXDR("base64"),
    liveUntilLedgerSeq: observation.liveUntilLedgerSeq,
    observedLedger: observation.observedLedger,
    remainingLedgers: observation.remainingLedgers,
    observedAt: new Date(observation.observedAt).toISOString(),
  };
}

async function main(args: string[]) {
  const contractId = args[0];
  if (args.length !== 1 || !contractId) {
    process.stderr.write("Usage: pnpm --filter @repo/stellar smoke:contractops -- <CONTRACT_ID>\n");
    process.exitCode = 2;
    return;
  }

  const result = await runContractOpsSmoke(contractId);
  if (result.error) process.stderr.write(`${result.error}\n`);
  if (result.report) process.stdout.write(`${JSON.stringify(result.report, null, 2)}\n`);
  process.exitCode = result.exitCode;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main(process.argv.slice(2));
}
