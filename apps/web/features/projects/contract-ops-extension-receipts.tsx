"use client";

import { api } from "@repo/backend/convex/_generated/api";
import { Badge } from "@repo/ui/components/ui-customs/badge";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardHeader } from "@repo/ui/components/ui/card";
import { Skeleton } from "@repo/ui/components/ui/skeleton";
import { useAction, usePaginatedQuery } from "convex/react";
import { RefreshCwIcon } from "lucide-react";
import { useRef, useState } from "react";

import type { Id } from "@repo/backend/convex/_generated/dataModel";

import {
  formatContractOpsReceiptDate,
  getContractOpsReceiptDisplayStatus,
  getContractOpsReceiptRecoveryKind,
  type ContractOpsExtensionReceipt,
  type ContractOpsReceiptDisplayStatus,
} from "./contract-ops-receipt-ui";
import { formatStroopsAsXlm } from "./gas-ui";
import { getTestnetTransactionExplorerUrl } from "./testnet-explorer";

const statusCopy: Record<ContractOpsReceiptDisplayStatus, string> = {
  pending: "Pending",
  duplicate: "Duplicate",
  unknown: "Unknown",
  failed: "Failed",
  rejected: "Rejected",
  not_sent: "Not sent",
  awaiting_verification: "Confirmed · awaiting TTL verification",
  verified: "Verified",
};

const statusVariant: Record<
  ContractOpsReceiptDisplayStatus,
  "warning" | "gray" | "destructive" | "success"
> = {
  pending: "warning",
  duplicate: "warning",
  unknown: "gray",
  failed: "destructive",
  rejected: "destructive",
  not_sent: "gray",
  awaiting_verification: "warning",
  verified: "success",
};

function formatLedger(value: number): string {
  return value.toLocaleString("en");
}

function ReceiptReading({
  title,
  reading,
}: {
  title: string;
  reading:
    | ContractOpsExtensionReceipt["baseline"]
    | ContractOpsExtensionReceipt["verifiedObservation"];
}) {
  return (
    <section className="grid gap-2 rounded-lg border bg-background/40 p-3" aria-label={title}>
      <h4 className="font-medium">{title}</h4>
      {reading ? (
        <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted-foreground">Observed ledger</dt>
            <dd className="font-mono">{formatLedger(reading.observedLedger)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Observed at</dt>
            <dd>
              <time dateTime={new Date(reading.observedAt).toISOString()}>
                {formatContractOpsReceiptDate(reading.observedAt)} UTC
              </time>
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Live until ledger</dt>
            <dd className="font-mono">{formatLedger(reading.liveUntilLedgerSeq)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Remaining at read</dt>
            <dd className="font-mono">{formatLedger(reading.remainingLedgers)} ledgers</dd>
          </div>
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">TTL reading unavailable.</p>
      )}
    </section>
  );
}

function ExtensionReceiptCard({
  receipt,
  canRecover,
  busy,
  working,
  feedback,
  onReconcile,
}: {
  receipt: ContractOpsExtensionReceipt;
  canRecover: boolean;
  busy: boolean;
  working: boolean;
  feedback: string;
  onReconcile: (receipt: ContractOpsExtensionReceipt) => void;
}) {
  const status = getContractOpsReceiptDisplayStatus(receipt);
  const recoveryKind = canRecover ? getContractOpsReceiptRecoveryKind(status) : null;
  const explorerUrl = getTestnetTransactionExplorerUrl(receipt.transactionHash);
  const entryLabel = receipt.entryKind === "instance" ? "Contract instance" : "WASM code";

  return (
    <li className="grid gap-4 rounded-xl border bg-card/50 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">{entryLabel}</h3>
            <Badge variant={statusVariant[status]}>{statusCopy[status]}</Badge>
          </div>
          <p className="font-mono text-sm break-all" title={receipt.contractId}>
            {receipt.contractId}
          </p>
        </div>
        {recoveryKind ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => onReconcile(receipt)}
            disabled={busy}
          >
            <RefreshCwIcon className={working ? "animate-spin" : undefined} />
            {working
              ? recoveryKind === "status"
                ? "Checking status…"
                : "Verifying TTL…"
              : recoveryKind === "status"
                ? "Check status"
                : "Retry TTL verification"}
          </Button>
        ) : null}
      </div>

      {recoveryKind ? (
        <p className="text-sm text-muted-foreground">
          Recovery uses the saved transaction hash and never sends the transaction again. It
          requires the original signing wallet with current owner or editor access.
        </p>
      ) : null}

      <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
        <div className="grid gap-1 sm:col-span-2">
          <dt className="text-muted-foreground">Transaction hash</dt>
          <dd className="font-mono break-all">{receipt.transactionHash}</dd>
          {explorerUrl ? (
            <a
              className="w-fit text-primary underline underline-offset-4"
              href={explorerUrl}
              target="_blank"
              rel="noreferrer"
            >
              View on Stellar Expert Testnet
            </a>
          ) : null}
        </div>
        {receipt.inclusionLedger !== undefined ? (
          <div>
            <dt className="text-muted-foreground">Inclusion ledger</dt>
            <dd className="font-mono">{formatLedger(receipt.inclusionLedger)}</dd>
          </div>
        ) : null}
        {receipt.intent ? (
          <>
            <div>
              <dt className="text-muted-foreground">Requested lifetime</dt>
              <dd className="font-mono">{formatLedger(receipt.intent.extendTo)} ledgers</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Simulated total fee</dt>
              <dd>
                <span className="font-mono">
                  {BigInt(receipt.intent.totalFeeStroops).toLocaleString("en")} stroops
                </span>{" "}
                <span className="text-muted-foreground">
                  ({formatStroopsAsXlm(String(receipt.intent.totalFeeStroops))})
                </span>
              </dd>
            </div>
          </>
        ) : null}
        {receipt.baseline.wasmHash ? (
          <div className="grid gap-1 sm:col-span-2">
            <dt className="text-muted-foreground">Saved WASM hash</dt>
            <dd className="font-mono break-all">{receipt.baseline.wasmHash}</dd>
          </div>
        ) : null}
      </dl>

      <div className="grid gap-3 lg:grid-cols-2">
        <ReceiptReading title="Before signing" reading={receipt.baseline} />
        <ReceiptReading title="After confirmation" reading={receipt.verifiedObservation} />
      </div>
      {feedback ? (
        <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
          {feedback}
        </p>
      ) : null}
    </li>
  );
}

export function ContractOpsExtensionReceipts({
  projectId,
  canRecover,
}: {
  projectId: Id<"projects">;
  canRecover: boolean;
}) {
  const receipts = usePaginatedQuery(
    api.contract_ops.query.listExtensionReceiptsByProject,
    { projectId },
    { initialNumItems: 20 },
  );
  const reconcileExtension = useAction(api.contract_ops.action.reconcileExtension);
  const [workingPreparationId, setWorkingPreparationId] =
    useState<Id<"contractOpsExtensionPreparations"> | null>(null);
  const workingRef = useRef(false);
  const [feedback, setFeedback] = useState<{
    preparationId: Id<"contractOpsExtensionPreparations">;
    message: string;
  } | null>(null);

  async function handleReconcile(receipt: ContractOpsExtensionReceipt) {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorkingPreparationId(receipt.preparationId);
    setFeedback(null);
    try {
      const result = await reconcileExtension({
        projectId,
        preparationId: receipt.preparationId,
      });
      if (result.status === "unauthorized") {
        setFeedback({
          preparationId: receipt.preparationId,
          message:
            "Recovery requires the original signing wallet with current owner or editor access.",
        });
      } else if (result.status === "unavailable") {
        setFeedback({
          preparationId: receipt.preparationId,
          message:
            "Testnet could not complete the check. The saved receipt is unchanged. Try again shortly.",
        });
      } else if (result.status === "confirmed") {
        setFeedback({
          preparationId: receipt.preparationId,
          message: result.verifiedObservation
            ? "The transaction is confirmed and TTL verification is saved."
            : "The transaction is confirmed. TTL verification is still pending.",
        });
      } else if (result.status === "failed") {
        setFeedback({
          preparationId: receipt.preparationId,
          message: `Testnet included this transaction and it failed in ledger ${formatLedger(result.inclusionLedger)}.`,
        });
      } else if (result.status === "pending" || result.status === "duplicate") {
        setFeedback({
          preparationId: receipt.preparationId,
          message: "The transaction is still unresolved. You can check its status again later.",
        });
      } else if (result.status === "unknown") {
        setFeedback({
          preparationId: receipt.preparationId,
          message:
            "The outcome is still unknown. The saved hash remains available for another check.",
        });
      } else if (result.status === "rejected" || result.status === "not_sent") {
        setFeedback({
          preparationId: receipt.preparationId,
          message:
            result.status === "rejected"
              ? "Testnet rejected this transaction. The saved receipt remains available."
              : "The saved preparation was not sent to Testnet.",
        });
      } else {
        setFeedback({
          preparationId: receipt.preparationId,
          message: "This preparation needs a new review before it can be submitted.",
        });
      }
    } catch {
      setFeedback({
        preparationId: receipt.preparationId,
        message: "The check was interrupted. The saved receipt remains available for recovery.",
      });
    } finally {
      workingRef.current = false;
      setWorkingPreparationId(null);
    }
  }

  return (
    <Card id="extension-receipts" aria-labelledby="extension-receipts-title">
      <CardHeader>
        <h2 id="extension-receipts-title" className="text-lg font-semibold">
          Extension receipts
        </h2>
        <p className="text-sm text-muted-foreground">
          Saved Testnet outcomes and TTL evidence for this project.
        </p>
      </CardHeader>
      <CardContent className="grid gap-4">
        {receipts.status === "LoadingFirstPage" ? (
          <div className="grid gap-3" aria-busy="true" aria-label="Loading extension receipts">
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : receipts.results.length === 0 ? (
          <p className="text-sm text-muted-foreground">No extension receipts yet.</p>
        ) : (
          <ul className="grid gap-3" aria-label="Testnet extension receipts">
            {receipts.results.map((receipt) => (
              <ExtensionReceiptCard
                key={receipt.preparationId}
                receipt={receipt}
                canRecover={canRecover}
                busy={workingPreparationId !== null}
                working={workingPreparationId === receipt.preparationId}
                feedback={feedback?.preparationId === receipt.preparationId ? feedback.message : ""}
                onReconcile={handleReconcile}
              />
            ))}
          </ul>
        )}
        {receipts.status === "CanLoadMore" || receipts.status === "LoadingMore" ? (
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            disabled={receipts.status === "LoadingMore"}
            onClick={() => receipts.loadMore(20)}
          >
            {receipts.status === "LoadingMore" ? "Loading…" : "Load more receipts"}
          </Button>
        ) : null}
        {canRecover ? null : (
          <p className="text-sm text-muted-foreground">
            Receipt recovery is available to the original signing wallet with current owner or
            editor access.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
