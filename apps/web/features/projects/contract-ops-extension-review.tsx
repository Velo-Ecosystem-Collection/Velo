"use client";

import { api } from "@repo/backend/convex/_generated/api";
import { Button } from "@repo/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@repo/ui/components/ui/dialog";
import { Input } from "@repo/ui/components/ui/input";
import { Label } from "@repo/ui/components/ui/label";
import { useAction } from "convex/react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";

import type { Id } from "@repo/backend/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";

import { formatStroopsAsXlm } from "./gas-ui";

const MAX_EXTENSION_LEDGER_COUNT = 0xffff_ffff;
const extensionLedgerPattern = /^[1-9]\d{0,9}$/;

type PreparedExtension = Extract<
  FunctionReturnType<typeof api.contract_ops.action.prepareExtension>,
  { status: "prepared" }
>;
type ExtensionPreparationResult = FunctionReturnType<
  typeof api.contract_ops.action.prepareExtension
>;

type ContractOpsExtensionReviewProps = {
  projectId: Id<"projects">;
  trackerId: Id<"contractOpsTrackers">;
  contractId: string;
  entryKind: "instance" | "code";
  sourceAddress: string;
  expectedWasmHash: string;
  eligible: boolean;
  now: number;
};

function formatLedgerCount(value: number): string {
  return value.toLocaleString("en");
}

function formatFeeStroops(value: number | string): string {
  return BigInt(value).toLocaleString("en");
}

function formatUtc(timestamp: number): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(timestamp);
}

function failureMessage(status: Exclude<ExtensionPreparationResult["status"], "prepared">): string {
  switch (status) {
    case "unauthorized":
      return "Your project access or wallet session no longer permits this review. Refresh access and try again.";
    case "unavailable":
      return "Testnet could not prepare this extension. Try again shortly.";
    case "unsupported":
      return "This contract entry cannot be extended.";
    case "stale":
      return "The entry changed or its baseline expired. Refresh the entry and prepare a new review.";
    case "invalid_target":
      return "Choose a lifetime greater than the current remaining TTL and within the Testnet limit.";
  }
}

export function ContractOpsExtensionReview({
  projectId,
  trackerId,
  contractId,
  entryKind,
  sourceAddress,
  expectedWasmHash,
  eligible,
  now,
}: ContractOpsExtensionReviewProps) {
  const inputId = useId();
  const prepareExtension = useAction(api.contract_ops.action.prepareExtension);
  const generation = useRef(0);
  const [open, setOpen] = useState(false);
  const [extendToDraft, setExtendToDraft] = useState("");
  const [prepared, setPrepared] = useState<PreparedExtension | null>(null);
  const [wasExpired, setWasExpired] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const isExpired = prepared !== null && now >= prepared.expiresAt;
  const showExpired = wasExpired || isExpired;
  const entryLabel = entryKind === "instance" ? "Contract instance" : "WASM code";

  useEffect(() => {
    return () => {
      generation.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!isExpired) return;
    setPrepared(null);
    setWasExpired(true);
    setFeedback("");
  }, [isExpired]);

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      generation.current += 1;
      setPending(false);
      setPrepared(null);
      setWasExpired(false);
      setError("");
      setFeedback("");
    }
    setOpen(nextOpen);
  }

  function handlePrepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const normalized = extendToDraft.trim();
    const extendTo = Number(normalized);
    if (
      !extensionLedgerPattern.test(normalized) ||
      !Number.isSafeInteger(extendTo) ||
      extendTo > MAX_EXTENSION_LEDGER_COUNT
    ) {
      setError("Enter a whole number from 1 to 4,294,967,295 ledgers.");
      setFeedback("");
      return;
    }

    const requestGeneration = generation.current + 1;
    generation.current = requestGeneration;
    setPrepared(null);
    setWasExpired(false);
    setError("");
    setFeedback("");
    setPending(true);

    void prepareExtension({
      projectId,
      trackerId,
      contractId,
      sourceAddress,
      network: "testnet",
      entryKind,
      expectedWasmHash,
      extendTo,
    })
      .then((result) => {
        if (generation.current !== requestGeneration) return;
        if (result.status === "prepared") {
          setWasExpired(false);
          setPrepared(result);
          setFeedback("Fresh Testnet review is ready.");
          return;
        }
        setError(failureMessage(result.status));
      })
      .catch(() => {
        if (generation.current === requestGeneration) {
          setError("The review could not be prepared. Check your access and try again.");
        }
      })
      .finally(() => {
        if (generation.current === requestGeneration) setPending(false);
      });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={!eligible}>
          Review extension
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Review {entryLabel.toLowerCase()} extension</DialogTitle>
          <DialogDescription>
            Prepare a fresh Testnet transaction for the selected entry. Preparation does not sign or
            submit the transaction.
          </DialogDescription>
        </DialogHeader>

        {prepared === null || showExpired ? (
          <form className="grid gap-4" onSubmit={handlePrepare}>
            <div className="grid gap-2">
              <Label htmlFor={inputId}>Requested lifetime in ledgers</Label>
              <Input
                id={inputId}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={extendToDraft}
                onChange={(event) => setExtendToDraft(event.target.value)}
                disabled={pending}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? `${inputId}-help ${inputId}-error` : `${inputId}-help`}
              />
              <p id={`${inputId}-help`} className="text-sm text-muted-foreground">
                This is the minimum remaining lifetime from execution. The fresh Testnet read must
                show that it increases the current remaining TTL.
              </p>
              {error ? (
                <p id={`${inputId}-error`} className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
              {showExpired ? (
                <p className="text-sm text-destructive" role="status">
                  This review expired. Prepare a new review before continuing.
                </p>
              ) : null}
            </div>
            {feedback && !showExpired ? (
              <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                {feedback}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Preparing review…" : showExpired ? "Prepare again" : "Prepare review"}
              </Button>
            </DialogFooter>
            {pending ? (
              <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                Reading the entry and simulating the Testnet transaction…
              </p>
            ) : null}
          </form>
        ) : (
          <section className="grid gap-4" aria-labelledby={`${inputId}-details`}>
            <h3 id={`${inputId}-details`} className="font-medium">
              Simulated transaction details
            </h3>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div className="grid gap-1 sm:col-span-2">
                <dt className="text-muted-foreground">Network</dt>
                <dd>Stellar Testnet</dd>
              </div>
              <div className="grid gap-1 sm:col-span-2">
                <dt className="text-muted-foreground">Contract</dt>
                <dd className="font-mono break-all">{prepared.review.contractId}</dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Entry</dt>
                <dd>{entryLabel}</dd>
              </div>
              {entryKind === "code" ? (
                <div className="grid gap-1 sm:col-span-2">
                  <dt className="text-muted-foreground">WASM hash</dt>
                  <dd className="font-mono break-all">{expectedWasmHash}</dd>
                </div>
              ) : null}
              <div className="grid gap-1 sm:col-span-2">
                <dt className="text-muted-foreground">Fee-paying wallet</dt>
                <dd className="font-mono break-all">{prepared.review.sourceAddress}</dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Baseline observed at UTC</dt>
                <dd>{formatUtc(prepared.review.baseline.observedAt)}</dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Observed ledger</dt>
                <dd className="font-mono">
                  {formatLedgerCount(prepared.review.baseline.observedLedger)}
                </dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Live until ledger</dt>
                <dd className="font-mono">
                  {formatLedgerCount(prepared.review.baseline.liveUntilLedgerSeq)}
                </dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Remaining at baseline</dt>
                <dd className="font-mono">
                  {formatLedgerCount(prepared.review.baseline.remainingLedgers)} ledgers
                </dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Requested lifetime</dt>
                <dd className="font-mono">{formatLedgerCount(prepared.review.extendTo)} ledgers</dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Simulation ledger</dt>
                <dd className="font-mono">{formatLedgerCount(prepared.review.simulationLedger)}</dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Inclusion fee</dt>
                <dd className="font-mono">
                  {formatFeeStroops(prepared.review.inclusionFeeStroops)} stroops
                </dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Resource fee</dt>
                <dd className="font-mono">
                  {formatFeeStroops(prepared.review.resourceFeeStroops)} stroops
                </dd>
              </div>
              <div className="grid gap-1">
                <dt className="text-muted-foreground">Total fee</dt>
                <dd>
                  <span className="font-mono">
                    {formatFeeStroops(prepared.review.totalFeeStroops)} stroops
                  </span>{" "}
                  <span className="text-muted-foreground">
                    ({formatStroopsAsXlm(String(prepared.review.totalFeeStroops))})
                  </span>
                </dd>
              </div>
              <div className="grid gap-1 sm:col-span-2">
                <dt className="text-muted-foreground">Review expires at UTC</dt>
                <dd>{formatUtc(prepared.expiresAt)}</dd>
              </div>
            </dl>
            {feedback ? (
              <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                {feedback}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Close review
              </Button>
            </DialogFooter>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
