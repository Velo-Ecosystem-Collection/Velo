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
import { Component, type ErrorInfo, type ReactNode, useState } from "react";

import type { Id } from "@repo/backend/convex/_generated/dataModel";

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
            <ul className="grid gap-3" aria-label="Tracked Testnet contracts">
              {trackerPage.results.map((tracker) => (
                <li key={tracker.trackerId} className="rounded-md border p-4">
                  <p className="font-mono text-sm break-all">{tracker.contractId}</p>
                </li>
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
