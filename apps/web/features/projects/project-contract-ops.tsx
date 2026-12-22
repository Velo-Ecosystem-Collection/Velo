"use client";

import { useWallet } from "@/core/wallet/wallet-provider";
import { api } from "@repo/backend/convex/_generated/api";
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
import { useAction, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { AlertCircleIcon, LockKeyholeIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { Component, type ErrorInfo, type ReactNode, useEffect, useRef, useState } from "react";

import type { Id } from "@repo/backend/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";

import {
  CONTRACT_OPS_FRESHNESS_MS,
  formatContractOpsObservedAt,
  getContractOpsObservationStatus,
  isContractOpsWarningCurrent,
  type ContractOpsEntry,
  type ContractOpsObservation,
} from "./contract-ops-observations";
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

function ContractOpsObservationRow({
  trackerId,
  entry,
  observation,
  outcome,
  warning,
  now,
}: {
  trackerId: Id<"contractOpsTrackers">;
  entry: ContractOpsEntry;
  observation: ContractOpsObservation | undefined;
  outcome: "success" | "instance_only" | "code_only" | "unavailable" | "unsupported" | undefined;
  warning: ContractOpsTracker["warnings"]["instance"];
  now: number;
}) {
  const title = entry === "instance" ? "Contract instance" : "WASM code";
  const headingId = `contractops-${trackerId}-${entry}`;
  const status = getContractOpsObservationStatus(entry, observation, outcome, now);
  const historical = status === "stale" || status === "unknown" || status === "unsupported";
  const value = (field: number | undefined) =>
    field === undefined ? "Unavailable" : field.toLocaleString("en");

  return (
    <section className="grid gap-3 rounded-md border p-4" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="font-medium">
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
          {observationStatusCopy[status]}
        </Badge>
        {isContractOpsWarningCurrent(warning, now) ? (
          <Badge variant="warning">Low TTL warning</Badge>
        ) : null}
      </div>
      {historical && observation ? (
        <p className="text-sm text-muted-foreground">
          Last known reading. The latest attempt did not provide a current value.
        </p>
      ) : null}
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Live until ledger</dt>
          <dd className="font-mono">{value(observation?.liveUntilLedgerSeq)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Observed ledger</dt>
          <dd className="font-mono">{value(observation?.observedLedger)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Remaining ledgers at read</dt>
          <dd className="font-mono">
            {value(
              observation
                ? Math.max(0, observation.liveUntilLedgerSeq - observation.observedLedger)
                : undefined,
            )}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Last successful read</dt>
          <dd>
            {observation ? (
              <time dateTime={new Date(observation.observedAt).toISOString()}>
                {formatContractOpsObservedAt(observation.observedAt)} UTC
              </time>
            ) : (
              "Unavailable"
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}

function ContractOpsTrackerCard({
  tracker,
  now,
  canManage,
  busy,
  onRefresh,
  onUntrack,
}: {
  tracker: ContractOpsTracker;
  now: number;
  canManage: boolean;
  busy: boolean;
  onRefresh: (trackerId: Id<"contractOpsTrackers">) => void;
  onUntrack: (trackerId: Id<"contractOpsTrackers">, contractId: string) => void;
}) {
  const outcome = tracker.latestAttempt?.outcome;

  return (
    <li className="grid gap-4 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-sm break-all">{tracker.contractId}</p>
        {canManage ? (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onRefresh(tracker.trackerId)}
            >
              <RefreshCwIcon /> Refresh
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
          entry="instance"
          observation={tracker.lastGoodInstance}
          outcome={tracker.linkEligible ? outcome : undefined}
          warning={tracker.warnings.instance}
          now={now}
        />
        <ContractOpsObservationRow
          trackerId={tracker.trackerId}
          entry="code"
          observation={tracker.lastGoodCode}
          outcome={tracker.linkEligible ? outcome : undefined}
          warning={tracker.warnings.code}
          now={now}
        />
      </div>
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
        <Card>
          <CardHeader>
            <h2 className="text-lg font-semibold">Track a contract</h2>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div className="grid gap-2">
              <label htmlFor="contractops-link" className="text-sm font-medium">
                Active Registry link
              </label>
              {links === undefined ? (
                <Skeleton className="h-9 w-full" />
              ) : links === null ? (
                <p className="text-sm text-muted-foreground">
                  Registry links could not be loaded. Existing tracked contracts remain available.
                </p>
              ) : activeLinks.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Add an active contract link in{" "}
                  <Link className="underline" href={`/projects/${projectId}/contracts`}>
                    Contracts
                  </Link>{" "}
                  before tracking.
                </p>
              ) : (
                <NativeSelect
                  id="contractops-link"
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
          </CardContent>
        </Card>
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
