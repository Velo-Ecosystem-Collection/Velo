"use client";

import { useWallet } from "@/core/wallet/wallet-provider";
import { api } from "@repo/backend/convex/_generated/api";
import { trackerWasmHash } from "@repo/backend/convex/contract_ops/observations";
import { Badge } from "@repo/ui/components/ui-customs/badge";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@repo/ui/components/ui/alert-dialog";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardHeader } from "@repo/ui/components/ui/card";
import { NativeSelect, NativeSelectOption } from "@repo/ui/components/ui/native-select";
import { Skeleton } from "@repo/ui/components/ui/skeleton";
import { cn } from "@repo/ui/lib/utils";
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { AlertCircleIcon, LockKeyholeIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { Component, type ErrorInfo, type ReactNode, useEffect, useRef, useState } from "react";

import type { Id } from "@repo/backend/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";

import { ContractOpsExtensionReceipts } from "./contract-ops-extension-receipts";
import { ContractOpsExtensionReview } from "./contract-ops-extension-review";
import {
  CONTRACT_OPS_FRESHNESS_MS,
  formatContractOpsObservedAt,
  getContractOpsObservationStatus,
  isContractOpsWarningCurrent,
  type ContractOpsEntry,
  type ContractOpsObservation,
} from "./contract-ops-observations";
import {
  ContractOpsTtlRing,
  formatContractOpsDuration,
  type ContractOpsRingTone,
} from "./contract-ops-ttl-ring";
import { ContractOpsWarningSettings } from "./contract-ops-warning-settings";

type ProjectContractOpsProps = {
  projectId: string;
};

type ContractOpsErrorBoundaryProps = {
  children: ReactNode;
  onRetry: () => void;
};

type ContractOpsErrorBoundaryState = {
  hasError: boolean;
};

class ContractOpsErrorBoundary extends Component<
  ContractOpsErrorBoundaryProps,
  ContractOpsErrorBoundaryState
> {
  state: ContractOpsErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ContractOpsErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _errorInfo: ErrorInfo) {
    // Keep query details out of the UI. The route provides a safe recovery path.
  }

  render() {
    if (this.state.hasError) {
      return <ContractOpsErrorState onRetry={this.props.onRetry} />;
    }

    return this.props.children;
  }
}

function ContractOpsErrorState({ onRetry }: { onRetry: () => void }) {
  return (
    <section className="grid gap-4" aria-labelledby="contractops-error-title">
      <h1 id="contractops-error-title" className="text-3xl font-semibold tracking-normal">
        ContractOps unavailable
      </h1>
      <Alert variant="destructive">
        <AlertCircleIcon />
        <AlertTitle>ContractOps data could not be loaded</AlertTitle>
        <AlertDescription>Retry the project read or return to the dashboard.</AlertDescription>
      </Alert>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={onRetry}>
          <RefreshCwIcon />
          Retry
        </Button>
        <Button asChild variant="outline">
          <Link href="/dashboard">Back to dashboard</Link>
        </Button>
      </div>
    </section>
  );
}

function ProjectUnavailableState() {
  return (
    <section className="grid gap-4" aria-labelledby="contractops-unavailable-title">
      <h1 id="contractops-unavailable-title" className="text-3xl font-semibold tracking-normal">
        Project unavailable
      </h1>
      <Alert variant="destructive">
        <LockKeyholeIcon />
        <AlertTitle>Project unavailable</AlertTitle>
        <AlertDescription>
          This project does not exist or you do not have access to it.
        </AlertDescription>
      </Alert>
      <Button asChild variant="outline" className="w-fit">
        <Link href="/dashboard">Back to dashboard</Link>
      </Button>
    </section>
  );
}

function ContractOpsLoadingState() {
  return (
    <section className="grid gap-6" aria-busy="true" aria-live="polite">
      <div className="grid gap-2">
        <Skeleton className="h-10 w-56" />
        <Skeleton className="h-5 w-full max-w-xl" />
      </div>
      <Card>
        <CardHeader>
          <Skeleton className="h-6 w-40" />
        </CardHeader>
        <CardContent className="grid gap-3">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </CardContent>
      </Card>
    </section>
  );
}

const observationStatusCopy = {
  live: "Live at last read",
  stale: "Stale",
  unknown: "Unknown",
  unsupported: "Unsupported",
  low_ttl: "Low TTL",
} as const;

type ContractOpsTracker = FunctionReturnType<
  typeof api.contract_ops.query.listByProject
>["page"][number];

function formatRelativeAge(timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

function ContractOpsObservationRow({
  trackerId,
  entry,
  observation,
  outcome,
  warning,
  thresholdLedgers,
  now,
  contractId,
  projectId,
  sourceAddress,
  identityType,
  canManage,
  linkEligible,
  expectedWasmHash,
}: {
  trackerId: Id<"contractOpsTrackers">;
  entry: ContractOpsEntry;
  observation: ContractOpsObservation | undefined;
  outcome: "success" | "instance_only" | "code_only" | "unavailable" | "unsupported" | undefined;
  warning: ContractOpsTracker["warnings"]["instance"];
  thresholdLedgers: number | null | undefined;
  now: number;
  contractId: string;
  projectId: Id<"projects">;
  sourceAddress: string;
  identityType: ReturnType<typeof useWallet>["identityType"];
  canManage: boolean;
  linkEligible: boolean;
  expectedWasmHash: string | null;
}) {
  const title = entry === "instance" ? "Contract instance" : "WASM code";
  const headingId = `contractops-${trackerId}-${entry}`;
  const status = getContractOpsObservationStatus(entry, observation, outcome, now);
  const historical = status === "stale" || status === "unknown" || status === "unsupported";
  const warningCurrent = isContractOpsWarningCurrent(warning, now);
  const remaining = observation
    ? Math.max(0, observation.liveUntilLedgerSeq - observation.observedLedger)
    : undefined;
  const value = (field: number | undefined) =>
    field === undefined ? "Unavailable" : field.toLocaleString("en");
  const tone: ContractOpsRingTone =
    warningCurrent || status === "low_ttl"
      ? "warning"
      : historical || !observation
        ? "muted"
        : "live";
  const ringLabel =
    remaining === undefined
      ? `${title}: no TTL reading`
      : `${title}: ${remaining.toLocaleString("en")} ledgers remaining at read`;

  return (
    <section
      className={cn(
        "group flex flex-col items-center gap-6 rounded-xl border bg-card/40 p-5 sm:flex-row sm:items-center",
        "transition-colors duration-300 hover:border-foreground/20 hover:bg-card/70",
        tone === "warning" && "border-amber-500/30",
      )}
      aria-labelledby={headingId}
    >
      <ContractOpsTtlRing
        className="w-40 sm:w-44"
        remainingLedgers={remaining}
        thresholdLedgers={thresholdLedgers}
        tone={tone}
        label={ringLabel}
      />
      <div className="grid w-full min-w-0 gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={headingId} className="text-lg font-semibold tracking-tight">
            {title}
          </h3>
          <Badge
            variant={
              status === "live"
                ? "success"
                : status === "unsupported"
                  ? "gray"
                  : status === "stale"
                    ? "warning"
                    : "outline"
            }
          >
            {status === "live" ? (
              <span className="relative mr-1.5 flex size-1.5" aria-hidden="true">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-current opacity-60" />
                <span className="relative inline-flex size-1.5 rounded-full bg-current" />
              </span>
            ) : null}
            {observationStatusCopy[status]}
          </Badge>
          {warningCurrent ? <Badge variant="warning">Low TTL warning</Badge> : null}
          {canManage &&
          linkEligible &&
          identityType === "classic" &&
          observation &&
          expectedWasmHash ? (
            <ContractOpsExtensionReview
              key={`${projectId}:${sourceAddress}:${trackerId}:${entry}:${expectedWasmHash}`}
              projectId={projectId}
              trackerId={trackerId}
              contractId={contractId}
              entryKind={entry}
              sourceAddress={sourceAddress}
              expectedWasmHash={expectedWasmHash}
              eligible={status === "live"}
              now={now}
            />
          ) : null}
          {canManage &&
          linkEligible &&
          identityType !== "classic" &&
          status === "live" &&
          observation ? (
            <p className="text-xs text-muted-foreground">
              Connect a classic Stellar wallet to review an extension.
            </p>
          ) : null}
        </div>
        {historical && observation ? (
          <p className="text-sm text-muted-foreground">
            Last known reading. The latest attempt did not provide a current value.
          </p>
        ) : null}
        <dl className="grid gap-3 text-sm">
          <div className="grid gap-1">
            <dt className="text-muted-foreground">Live until ledger</dt>
            <dd className="font-mono text-2xl tabular-nums">
              {value(observation?.liveUntilLedgerSeq)}
            </dd>
          </div>
          <div className="grid gap-1">
            <dt className="sr-only">Remaining ledgers at read</dt>
            <dd
              className={cn(
                "text-base",
                tone === "warning" ? "text-amber-400" : "text-muted-foreground",
              )}
            >
              {remaining === undefined ? (
                "Remaining ledgers unavailable"
              ) : (
                <>
                  ≈ <span className="font-mono tabular-nums">{value(remaining)}</span> ledgers left
                  <span className="text-muted-foreground">
                    {" "}
                    · ~{formatContractOpsDuration(remaining)}
                  </span>
                </>
              )}
            </dd>
          </div>
          <div className="grid gap-x-6 gap-y-2 border-t pt-3 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">Observed ledger</dt>
              <dd className="font-mono">{value(observation?.observedLedger)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Last successful read</dt>
              <dd>
                {observation ? (
                  <time
                    dateTime={new Date(observation.observedAt).toISOString()}
                    title={formatRelativeAge(observation.observedAt, now)}
                  >
                    {formatContractOpsObservedAt(observation.observedAt)} UTC
                  </time>
                ) : (
                  "Unavailable"
                )}
              </dd>
            </div>
          </div>
        </dl>
      </div>
    </section>
  );
}

function ContractOpsTrackerCard({
  tracker,
  projectId,
  sourceAddress,
  identityType,
  thresholdLedgers,
  now,
  canManage,
  busy,
  onRefresh,
  onUntrack,
}: {
  tracker: ContractOpsTracker;
  projectId: Id<"projects">;
  sourceAddress: string;
  identityType: ReturnType<typeof useWallet>["identityType"];
  thresholdLedgers: number | null | undefined;
  now: number;
  canManage: boolean;
  busy: boolean;
  onRefresh: (trackerId: Id<"contractOpsTrackers">) => void;
  onUntrack: (trackerId: Id<"contractOpsTrackers">, contractId: string) => void;
}) {
  const outcome = tracker.latestAttempt?.outcome;
  const observations = [tracker.lastGoodInstance, tracker.lastGoodCode].filter(
    (observation): observation is ContractOpsObservation => observation !== undefined,
  );
  const latestObservation = observations.reduce<ContractOpsObservation | undefined>(
    (latest, observation) =>
      latest === undefined || observation.observedAt > latest.observedAt ? observation : latest,
    undefined,
  );
  const expectedWasmHash = trackerWasmHash(tracker);

  return (
    <li className="grid gap-4 overflow-hidden rounded-xl border bg-gradient-to-b from-card to-background p-4 shadow-sm transition-shadow duration-300 hover:shadow-lg sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3 rounded-lg border bg-background/60 py-1.5 pr-1.5 pl-3">
          <span className="font-mono text-sm text-muted-foreground" aria-hidden="true">
            Contract
          </span>
          <p
            className="min-w-0 rounded-md border border-violet-500/40 bg-violet-500/5 px-2.5 py-1 font-mono text-sm break-all"
            title={tracker.contractId}
          >
            {tracker.contractId}
          </p>
        </div>
        {canManage ? (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onRefresh(tracker.trackerId)}
            >
              <RefreshCwIcon className={cn(busy && "animate-spin")} /> Refresh
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Untrack contract ${tracker.contractId}`}
                >
                  <Trash2Icon /> Untrack
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Untrack this contract?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This removes its saved TTL readings from ContractOps. The official Registry link
                    remains active.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => onUntrack(tracker.trackerId, tracker.contractId)}
                  >
                    Untrack contract
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        ) : null}
      </div>
      {!tracker.linkEligible ? (
        <Alert>
          <AlertCircleIcon />
          <AlertTitle>Registry link unavailable</AlertTitle>
          <AlertDescription>
            Current warnings are hidden. Saved TTL readings are historical until the active Registry
            link is restored.
          </AlertDescription>
        </Alert>
      ) : null}
      {tracker.linkEligible && tracker.warningEvaluationPending ? (
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Threshold evaluation pending. The current warning setting will apply after the next check.
        </p>
      ) : null}
      {outcome === "unavailable" && tracker.latestAttempt ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertTitle>Latest TTL read unavailable</AlertTitle>
          <AlertDescription>
            Attempted{" "}
            <time dateTime={new Date(tracker.latestAttempt.attemptedAt).toISOString()}>
              {formatContractOpsObservedAt(tracker.latestAttempt.attemptedAt)} UTC
            </time>
            . Last successful readings are shown below when available.
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2">
        <ContractOpsObservationRow
          trackerId={tracker.trackerId}
          contractId={tracker.contractId}
          entry="instance"
          observation={tracker.lastGoodInstance}
          outcome={tracker.linkEligible ? outcome : undefined}
          warning={tracker.warnings.instance}
          thresholdLedgers={thresholdLedgers}
          now={now}
          projectId={projectId}
          sourceAddress={sourceAddress}
          identityType={identityType}
          canManage={canManage}
          linkEligible={tracker.linkEligible}
          expectedWasmHash={expectedWasmHash}
        />
        <ContractOpsObservationRow
          trackerId={tracker.trackerId}
          contractId={tracker.contractId}
          entry="code"
          observation={tracker.lastGoodCode}
          outcome={tracker.linkEligible ? outcome : undefined}
          warning={tracker.warnings.code}
          thresholdLedgers={thresholdLedgers}
          now={now}
          projectId={projectId}
          sourceAddress={sourceAddress}
          identityType={identityType}
          canManage={canManage}
          linkEligible={tracker.linkEligible}
          expectedWasmHash={expectedWasmHash}
        />
      </div>
      {latestObservation ? (
        <p className="text-center font-mono text-xs text-muted-foreground">
          Last observed ledger {latestObservation.observedLedger.toLocaleString("en")} · refreshed{" "}
          {formatRelativeAge(latestObservation.observedAt, now)}
        </p>
      ) : null}
    </li>
  );
}

function ProjectContractOpsContent({ projectId }: ProjectContractOpsProps) {
  const wallet = useWallet();
  const typedProjectId = projectId as Id<"projects">;
  const project = useQuery(
    api.projects.query.getById,
    wallet.address ? { id: typedProjectId } : "skip",
  );
  const trackerPage = usePaginatedQuery(
    api.contract_ops.query.listByProject,
    wallet.address && project ? { projectId: typedProjectId } : "skip",
    { initialNumItems: 20 },
  );
  const warningSettings = useQuery(
    api.contract_ops.query.getWarningSettings,
    wallet.address && project ? { projectId: typedProjectId } : "skip",
  );
  const [now, setNow] = useState(() => Date.now());
  const [selectedLinkId, setSelectedLinkId] = useState("");
  const canManage = project?.role === "owner" || project?.role === "editor";
  const links = useQuery(
    api.project_contracts.query.listByProject,
    wallet.address && project && canManage ? { projectId: typedProjectId } : "skip",
  );
  const activeLinks = links?.filter((link) => link.status === "active") ?? [];
  const effectiveLinkId = activeLinks.some((link) => link._id === selectedLinkId)
    ? selectedLinkId
    : activeLinks[0]?._id;
  const startTracking = useAction(api.contract_ops.action.startTracking);
  const refresh = useAction(api.contract_ops.action.refresh);
  const stopTracking = useMutation(api.contract_ops.mutation.stopTracking);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  async function runOperation(operation: () => Promise<string>) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setFeedback("");
    try {
      setFeedback(await operation());
    } catch {
      setFeedback("The request could not be completed. Check your access and try again.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }

  function handleTrack() {
    if (!effectiveLinkId) return;
    void runOperation(async () => {
      const result = await startTracking({
        projectId: typedProjectId,
        projectContractId: effectiveLinkId as Id<"projectContracts">,
      });
      if (result.status === "tracked") return "Contract tracking started.";
      if (result.status === "already_tracked") return "This contract is already tracked.";
      if (result.status === "cooldown")
        return `Please wait ${Math.ceil(result.retryAfterMs / 1000)} seconds before another Testnet read.`;
      if (result.status === "unsupported")
        return "This contract type is not supported for TTL tracking.";
      if (result.status === "stale")
        return "The Registry link changed during the request. Reload the project and try again.";
      return result.status === "unauthorized"
        ? "Your project role no longer allows tracking."
        : "The Testnet read is unavailable. Try again shortly.";
    });
  }

  function handleRefresh(trackerId: Id<"contractOpsTrackers">) {
    void runOperation(async () => {
      const result = await refresh({ projectId: typedProjectId, trackerId });
      if (result.status === "refreshed")
        return "Refresh attempt completed. Review the observation status for the latest reading.";
      if (result.status === "cooldown")
        return `Please wait ${Math.ceil(result.retryAfterMs / 1000)} seconds before another Testnet read.`;
      if (result.status === "stale")
        return "The tracked Registry link changed during the request. Reload and try again.";
      if (result.status === "unauthorized") return "Your project role no longer allows refreshing.";
      return "The Testnet read is unavailable. Previous readings are retained when available.";
    });
  }

  function handleUntrack(trackerId: Id<"contractOpsTrackers">) {
    void runOperation(async () => {
      await stopTracking({ projectId: typedProjectId, trackerId });
      return "Contract untracked. Its official Registry link remains active.";
    });
  }

  if (!wallet.address || project === undefined) {
    return <ContractOpsLoadingState />;
  }

  if (project === null) {
    return <ProjectUnavailableState />;
  }

  return (
    <section className="grid min-w-0 gap-6" aria-labelledby="contractops-title">
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 id="contractops-title" className="text-3xl font-semibold tracking-normal">
            ContractOps
          </h1>
          <Badge variant="info">Testnet</Badge>
          <a
            className="text-sm text-primary underline underline-offset-4"
            href="#extension-receipts"
          >
            Extension receipts
          </a>
        </div>
        <p className="text-sm text-muted-foreground">
          Tracked contracts for <span className="font-medium text-foreground">{project.name}</span>.
        </p>
      </header>

      <ContractOpsWarningSettings
        key={`${projectId}:${wallet.address}`}
        projectId={typedProjectId}
        canManage={canManage}
      />

      {canManage ? (
        <section
          className="grid gap-2 rounded-xl border bg-card/60 p-3 shadow-sm"
          aria-labelledby="contractops-track-title"
        >
          <h2 id="contractops-track-title" className="sr-only">
            Track a contract
          </h2>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-3 rounded-lg border bg-background/60 px-3 py-1.5 transition-colors focus-within:border-violet-500/60">
              <label htmlFor="contractops-link" className="sr-only">
                Active Registry link
              </label>
              <span className="font-mono text-sm text-muted-foreground" aria-hidden="true">
                Contract
              </span>
              {links === undefined ? (
                <Skeleton className="h-9 w-full" />
              ) : links === null ? (
                <span className="text-sm text-muted-foreground">
                  Registry links could not be loaded. Existing tracked contracts remain available.
                </span>
              ) : activeLinks.length === 0 ? (
                <span className="text-sm text-muted-foreground">
                  Add an active contract link in{" "}
                  <Link className="underline" href={`/projects/${projectId}/contracts`}>
                    Contracts
                  </Link>{" "}
                  before tracking.
                </span>
              ) : (
                <NativeSelect
                  id="contractops-link"
                  wrapperClassName="min-w-0 flex-1"
                  className="border-violet-500/40 font-mono"
                  value={effectiveLinkId ?? ""}
                  onChange={(event) => setSelectedLinkId(event.target.value)}
                  disabled={pending}
                >
                  {activeLinks.map((link) => (
                    <NativeSelectOption key={link._id} value={link._id}>
                      {link.contractId}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              )}
            </div>
            {activeLinks.length > 0 ? (
              <Button type="button" onClick={handleTrack} disabled={pending || links === undefined}>
                {pending ? "Working…" : "Track contract"}
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}
      {feedback ? (
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {feedback}
        </p>
      ) : null}

      {trackerPage.status === "LoadingFirstPage" ? (
        <ContractOpsLoadingState />
      ) : trackerPage.results.length === 0 ? (
        <Card>
          <CardHeader>
            <h2 className="text-lg font-semibold">No tracked contracts</h2>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            This project does not have any tracked contracts yet.{" "}
            {canManage ? "Choose an active Registry link above to start tracking." : ""}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <h2 className="text-lg font-semibold">Tracked contracts</h2>
          </CardHeader>
          <CardContent className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              Readings are marked stale after {CONTRACT_OPS_FRESHNESS_MS / 60_000} minutes.
              Remaining ledgers are recorded at the time of each read.
            </p>
            <ul className="grid gap-3" aria-label="Tracked Testnet contracts">
              {trackerPage.results.map((tracker) => (
                <ContractOpsTrackerCard
                  key={tracker.trackerId}
                  tracker={tracker}
                  projectId={typedProjectId}
                  sourceAddress={wallet.address ?? ""}
                  identityType={wallet.identityType}
                  thresholdLedgers={warningSettings?.thresholdLedgers}
                  now={now}
                  canManage={canManage}
                  busy={pending}
                  onRefresh={handleRefresh}
                  onUntrack={handleUntrack}
                />
              ))}
            </ul>
            {trackerPage.status === "CanLoadMore" || trackerPage.status === "LoadingMore" ? (
              <Button
                type="button"
                variant="outline"
                className="w-fit"
                disabled={trackerPage.status === "LoadingMore"}
                onClick={() => trackerPage.loadMore(20)}
              >
                {trackerPage.status === "LoadingMore" ? "Loading…" : "Load more"}
              </Button>
            ) : null}
          </CardContent>
        </Card>
      )}
      <ContractOpsExtensionReceipts
        projectId={typedProjectId}
        canRecover={canManage && wallet.identityType === "classic"}
      />
    </section>
  );
}

export function ProjectContractOps({ projectId }: ProjectContractOpsProps) {
  const wallet = useWallet();
  const [retryKey, setRetryKey] = useState(0);
  const boundaryKey = `${projectId}:${wallet.address ?? "disconnected"}:${retryKey}`;

  return (
    <ContractOpsErrorBoundary
      key={boundaryKey}
      onRetry={() => setRetryKey((current) => current + 1)}
    >
      <ProjectContractOpsContent projectId={projectId} />
    </ContractOpsErrorBoundary>
  );
}
