"use client";

import { useWallet } from "@/core/wallet/wallet-provider";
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
type ExtensionSubmissionResult = FunctionReturnType<typeof api.contract_ops.action.submitExtension>;
type SignedExtension = {
  preparationId: Id<"contractOpsExtensionPreparations">;
  xdr: string;
};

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

function signingFailureMessage(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "WALLET_REJECTED") {
      return "Signing was declined. Your review is still available until it expires.";
    }
    if (error.code === "WALLET_STALE_SESSION" || error.code === "WALLET_NOT_CONNECTED") {
      return "Your wallet session changed. Reconnect and prepare a new review before signing.";
    }
    if (error.code === "WALLET_NETWORK_MISMATCH") {
      return "Your wallet is no longer on Testnet. Reconnect on Testnet and prepare a new review.";
    }
  }
  return "The wallet could not sign this Testnet transaction. Your review is still available until it expires.";
}

function submissionFailureMessage(status: ExtensionSubmissionResult["status"]): string {
  switch (status) {
    case "unauthorized":
      return "Your project access or wallet session changed. Refresh access and prepare a new review.";
    case "invalid_envelope":
      return "The signed transaction did not match this review. Prepare a new review before submitting.";
    case "stale":
      return "The entry or account sequence changed. Prepare a new review before submitting.";
    case "expired":
      return "This review expired. Prepare a new review before submitting.";
    case "not_sent":
      return "Access or eligibility changed before submission. No transaction was sent. Prepare a new review.";
    case "unavailable":
      return "Testnet could not verify this transaction. Check its hash before taking another action.";
    case "pending":
    case "duplicate":
    case "confirmed":
    case "failed":
    case "rejected":
    case "unknown":
      return "";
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
  const wallet = useWallet();
  const prepareExtension = useAction(api.contract_ops.action.prepareExtension);
  const submitExtension = useAction(api.contract_ops.action.submitExtension);
  const generation = useRef(0);
  const signingRef = useRef(false);
  const [open, setOpen] = useState(false);
  const [extendToDraft, setExtendToDraft] = useState("");
  const [prepared, setPrepared] = useState<PreparedExtension | null>(null);
  const [reviewWalletId, setReviewWalletId] = useState<string | null>(null);
  const [wasExpired, setWasExpired] = useState(false);
  const [pending, setPending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submissionAttempted, setSubmissionAttempted] = useState(false);
  const [signed, setSigned] = useState<SignedExtension | null>(null);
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
    generation.current += 1;
    signingRef.current = false;
    setPrepared(null);
    setReviewWalletId(null);
    setSigned(null);
    setPending(false);
    setSubmitting(false);
    setSubmissionAttempted(false);
    setWasExpired(true);
    setFeedback("");
  }, [isExpired]);

  useEffect(() => {
    if (!prepared) return;
    if (
      wallet.address === prepared.review.sourceAddress &&
      wallet.identityType === "classic" &&
      wallet.walletId === reviewWalletId
    ) {
      return;
    }

    generation.current += 1;
    signingRef.current = false;
    setPrepared(null);
    setSigned(null);
    setPending(false);
    setSubmitting(false);
    setError("Your wallet changed. Reconnect and prepare a new review before signing.");
    setFeedback("");
  }, [prepared, reviewWalletId, wallet.address, wallet.identityType, wallet.walletId]);

  useEffect(() => {
    if (!open || !prepared || wasExpired) return;
    const delay = prepared.expiresAt - Date.now();
    if (delay <= 0) {
      setWasExpired(true);
      setPrepared(null);
      setReviewWalletId(null);
      setSigned(null);
      setPending(false);
      setSubmitting(false);
      setSubmissionAttempted(false);
      setFeedback("");
      generation.current += 1;
      signingRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      generation.current += 1;
      signingRef.current = false;
      setPrepared(null);
      setReviewWalletId(null);
      setSigned(null);
      setPending(false);
      setSubmitting(false);
      setSubmissionAttempted(false);
      setWasExpired(true);
      setFeedback("");
    }, delay);
    return () => window.clearTimeout(timer);
  }, [open, prepared, signed, wasExpired]);

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      generation.current += 1;
      signingRef.current = false;
      setPending(false);
      setSubmitting(false);
      setSubmissionAttempted(false);
      setPrepared(null);
      setSigned(null);
      setReviewWalletId(null);
      setWasExpired(false);
      setError("");
      setFeedback("");
    }
    setOpen(nextOpen);
  }

  async function handleSign() {
    if (!prepared || pending || signingRef.current || signed || submissionAttempted || showExpired)
      return;
    if (Date.now() >= prepared.expiresAt) {
      generation.current += 1;
      setPrepared(null);
      setSigned(null);
      setReviewWalletId(null);
      setPending(false);
      setWasExpired(true);
      setError("");
      setFeedback("");
      return;
    }
    if (
      wallet.status !== "connected" ||
      wallet.identityType !== "classic" ||
      wallet.address !== prepared.review.sourceAddress ||
      wallet.walletId !== reviewWalletId
    ) {
      setPrepared(null);
      setSigned(null);
      setReviewWalletId(null);
      setError("Your wallet session changed. Reconnect and prepare a new review before signing.");
      setFeedback("");
      return;
    }

    const signingGeneration = generation.current + 1;
    generation.current = signingGeneration;
    signingRef.current = true;
    setPending(true);
    setError("");
    setFeedback("Approve the reviewed Testnet transaction in your wallet.");

    try {
      const signedXdr = await wallet.signTransaction(prepared.unsignedXdr);
      if (generation.current !== signingGeneration) return;
      if (Date.now() >= prepared.expiresAt) {
        setPrepared(null);
        setSigned(null);
        setReviewWalletId(null);
        setWasExpired(true);
        setFeedback("");
        return;
      }
      if (typeof signedXdr !== "string" || signedXdr.trim().length === 0) {
        throw new Error("Wallet returned an empty signed transaction.");
      }
      setPrepared({ ...prepared, unsignedXdr: "" });
      setSigned({ preparationId: prepared.preparationId, xdr: signedXdr });
      setFeedback("Wallet signature received. Transaction has not been submitted.");
    } catch (signError) {
      if (generation.current !== signingGeneration) return;
      if (
        signError &&
        typeof signError === "object" &&
        "code" in signError &&
        (signError.code === "WALLET_STALE_SESSION" ||
          signError.code === "WALLET_NOT_CONNECTED" ||
          signError.code === "WALLET_NETWORK_MISMATCH")
      ) {
        setPrepared(null);
        setSigned(null);
        setReviewWalletId(null);
      }
      setError(signingFailureMessage(signError));
      setFeedback("");
    } finally {
      if (generation.current === signingGeneration) {
        signingRef.current = false;
        setPending(false);
      }
    }
  }

  async function handleSubmit() {
    if (!prepared || !signed || pending || signingRef.current || submissionAttempted || showExpired)
      return;
    if (Date.now() >= prepared.expiresAt) {
      setPrepared(null);
      setSigned(null);
      setReviewWalletId(null);
      setWasExpired(true);
      setFeedback("");
      return;
    }
    if (
      wallet.status !== "connected" ||
      wallet.identityType !== "classic" ||
      wallet.address !== prepared.review.sourceAddress ||
      wallet.walletId !== reviewWalletId
    ) {
      setPrepared(null);
      setSigned(null);
      setReviewWalletId(null);
      setError(
        "Your wallet session changed. Reconnect and prepare a new review before submitting.",
      );
      setFeedback("");
      return;
    }

    const submission = signed;
    const submissionGeneration = generation.current + 1;
    generation.current = submissionGeneration;
    signingRef.current = true;
    setPending(true);
    setSubmitting(true);
    setSigned(null);
    setSubmissionAttempted(true);
    setError("");
    setFeedback(`Submitting once to Testnet. Transaction hash ${prepared.preparedHash}.`);

    try {
      const result = await submitExtension({
        projectId,
        preparationId: submission.preparationId,
        signedXdr: submission.xdr,
      });
      if (generation.current !== submissionGeneration) return;
      if (
        result.status === "unauthorized" ||
        result.status === "invalid_envelope" ||
        result.status === "stale" ||
        result.status === "expired" ||
        result.status === "unavailable" ||
        result.status === "not_sent"
      ) {
        setError(submissionFailureMessage(result.status));
        setFeedback("");
        setPrepared(null);
        setReviewWalletId(null);
        setSubmissionAttempted(false);
        return;
      }
      if (result.status === "pending") {
        setFeedback(
          `Testnet accepted the transaction. Check its status by hash ${result.transactionHash}.`,
        );
      } else if (result.status === "duplicate") {
        setFeedback(
          `Testnet already has this transaction. Check its status by hash ${result.transactionHash}.`,
        );
      } else if (result.status === "confirmed") {
        setFeedback(
          result.verifiedObservation
            ? `Testnet confirmed the transaction in ledger ${result.inclusionLedger}, and the selected entry's TTL increased to ledger ${result.verifiedObservation.liveUntilLedgerSeq} in observation ledger ${result.verifiedObservation.observedLedger}. Hash ${result.transactionHash}.`
            : `Testnet confirmed the transaction in ledger ${result.inclusionLedger}. TTL verification is pending. Hash ${result.transactionHash}.`,
        );
      } else if (result.status === "failed") {
        setError(
          `Testnet included the transaction in ledger ${result.inclusionLedger}, but it failed. Reference hash ${result.transactionHash}.`,
        );
        setFeedback("");
      } else if (result.status === "rejected") {
        setError(`Testnet rejected the transaction. Reference hash ${result.transactionHash}.`);
        setFeedback("");
      } else if (result.status === "unknown") {
        setError(
          `The submission outcome is unknown. Do not submit again. Check hash ${result.transactionHash}.`,
        );
        setFeedback("");
      }
    } catch {
      if (generation.current === submissionGeneration) {
        setError(
          `The submission outcome is unknown. Do not submit again. Check hash ${prepared.preparedHash}.`,
        );
        setFeedback("");
      }
    } finally {
      if (generation.current === submissionGeneration) {
        signingRef.current = false;
        setPending(false);
        setSubmitting(false);
      }
    }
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
    setReviewWalletId(null);
    setSubmissionAttempted(false);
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
          setReviewWalletId(wallet.walletId);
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
            Review a fresh Testnet transaction, approve it in your wallet, then submit it to Stellar
            Testnet.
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
            {error ? (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            {feedback ? (
              <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                {feedback}
              </p>
            ) : null}
            <DialogFooter>
              {!signed && !submissionAttempted && !showExpired ? (
                <Button type="button" onClick={handleSign} disabled={pending || !prepared}>
                  {pending ? "Waiting for wallet…" : "Sign with wallet"}
                </Button>
              ) : null}
              {(signed || submitting) && !showExpired ? (
                <Button type="button" onClick={handleSubmit} disabled={pending || !prepared}>
                  {submitting ? "Submitting once…" : "Submit to Testnet"}
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                Close review
              </Button>
            </DialogFooter>
            {pending ? (
              <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
                {submitting
                  ? "The signed envelope has been sent for one Testnet submission. Closing the review cannot cancel it."
                  : "Confirm the transaction in your connected Testnet wallet. Closing this review discards a late signing response."}
              </p>
            ) : null}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
