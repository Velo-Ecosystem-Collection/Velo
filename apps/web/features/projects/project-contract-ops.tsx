"use client";

import { useWallet } from "@/core/wallet/wallet-provider";
import { api } from "@repo/backend/convex/_generated/api";
import { Badge } from "@repo/ui/components/ui-customs/badge";
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/ui/alert";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardHeader } from "@repo/ui/components/ui/card";
import { Skeleton } from "@repo/ui/components/ui/skeleton";
import { usePaginatedQuery, useQuery } from "convex/react";
import { AlertCircleIcon, LockKeyholeIcon, RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from "react";

import type { Id } from "@repo/backend/convex/_generated/dataModel";

import {
  CONTRACT_OPS_FRESHNESS_MS,
  formatContractOpsObservedAt,
  getContractOpsObservationStatus,
  type ContractOpsEntry,
  type ContractOpsObservation,
} from "./contract-ops-observations";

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

function ContractOpsObservationRow({
  trackerId,
  entry,
  observation,
  outcome,
  now,
}: {
  trackerId: Id<"contractOpsTrackers">;
  entry: ContractOpsEntry;
  observation: ContractOpsObservation | undefined;
  outcome: "success" | "instance_only" | "code_only" | "unavailable" | "unsupported" | undefined;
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
}: {
  tracker: {
    trackerId: Id<"contractOpsTrackers">;
    contractId: string;
    latestAttempt?: {
      outcome: "success" | "instance_only" | "code_only" | "unavailable" | "unsupported";
      attemptedAt: number;
    };
    lastGoodInstance?: ContractOpsObservation;
    lastGoodCode?: ContractOpsObservation;
  };
  now: number;
}) {
  const outcome = tracker.latestAttempt?.outcome;

  return (
    <li className="grid gap-4 rounded-md border p-4">
      <p className="font-mono text-sm break-all">{tracker.contractId}</p>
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
          outcome={outcome}
          now={now}
        />
        <ContractOpsObservationRow
          trackerId={tracker.trackerId}
          entry="code"
          observation={tracker.lastGoodCode}
          outcome={outcome}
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

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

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

      {trackerPage.status === "LoadingFirstPage" ? (
        <ContractOpsLoadingState />
      ) : trackerPage.results.length === 0 ? (
        <Card>
          <CardHeader>
            <h2 className="text-lg font-semibold">No tracked contracts</h2>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            This project does not have any tracked contracts yet.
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
                <ContractOpsTrackerCard key={tracker.trackerId} tracker={tracker} now={now} />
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
