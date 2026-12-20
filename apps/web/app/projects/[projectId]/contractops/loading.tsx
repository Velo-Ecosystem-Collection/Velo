import { Skeleton } from "@repo/ui/components/ui/skeleton";

export default function ProjectContractOpsLoading() {
  return (
    <main className="grid gap-6 p-4 sm:p-6 lg:p-8" aria-busy="true" aria-live="polite">
      <Skeleton className="h-10 w-64" />
      <Skeleton className="h-5 w-full max-w-xl" />
      <Skeleton className="h-48 w-full" />
    </main>
  );
}
