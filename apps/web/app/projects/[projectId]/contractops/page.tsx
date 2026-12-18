import { AppShell } from "@/core/app-shell";
import { ProjectContractOps } from "@/features/projects/project-contract-ops";

type ProjectContractOpsPageProps = {
  params: Promise<{
    projectId: string;
  }>;
};

export default async function ProjectContractOpsPage({ params }: ProjectContractOpsPageProps) {
  const { projectId } = await params;

  return (
    <AppShell>
      <ProjectContractOps projectId={projectId} />
    </AppShell>
  );
}
