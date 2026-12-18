"use client";

import { NavMain } from "@repo/ui/components/ui-customs/sidebar/nav-main";
import { NavUser, SidebarUser } from "@repo/ui/components/ui-customs/sidebar/nav-user";
import {
  ProjectSwitcher,
  SwitcherProject,
} from "@repo/ui/components/ui-customs/sidebar/project-switcher";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from "@repo/ui/components/ui/sidebar";
import {
  ActivityIcon,
  BookOpenIcon,
  BracesIcon,
  FileCheckIcon,
  FileTextIcon,
  KeyIcon,
  LayoutDashboardIcon,
  TerminalIcon,
  FlaskConicalIcon,
  WalletIcon,
  WebhookIcon,
  BanknoteIcon,
  CreditCardIcon,
} from "lucide-react";
import * as React from "react";

import { isSidebarPathActive, projectDestination } from "./project-navigation";

export type SidebarProps = React.ComponentProps<typeof Sidebar> & {
  user: SidebarUser | null;
  projects?: SwitcherProject[];
  activeProjectId?: string | null;
  currentPath?: string;
  onSelectProject?: (id: string) => void;
  onCreateProject?: () => void;
  onEditProfile?: () => void;
  onDisconnect?: () => void;
  onNavigate?: (url: string) => void;
  onPrefetch?: (url: string) => void;
  onOpenArc?: () => void;
  onConnect?: () => void;
  isConnecting?: boolean;
};

export function AppSidebar({
  user,
  projects = [],
  activeProjectId,
  currentPath,
  onSelectProject,
  onCreateProject,
  onEditProfile,
  onDisconnect,
  onNavigate,
  onPrefetch,
  onOpenArc,
  onConnect,
  isConnecting,
  ...props
}: SidebarProps) {
  const activeProject = projects.find((project) => project.id === activeProjectId);
  const isProjectOwner = activeProject?.role === "owner";
  const canOpenArc =
    activeProject?.status === "registered" &&
    (activeProject.role === "owner" || activeProject.role === "editor");
  const ownerOnlyNavItems = new Set([
    "Integration",
    "API Keys",
    "Wallets",
    "Payments",
    "Settlement",
  ]);
  const projectBaseUrl = activeProject ? `/projects/${activeProject.id}` : "/dashboard";
  const gasUrl = projectDestination(activeProjectId, "/gas") ?? "/dashboard";
  const publicProofUrl = activeProject?.slug ? `/verify/${activeProject.slug}` : "/dashboard";
  const settingsUrl = activeProject ? `/projects/${activeProject.id}/settings` : undefined;

  const navItems = [
    {
      title: "Dashboard",
      url: "/dashboard",
      icon: LayoutDashboardIcon,
    },
  ].map((item) => ({
    ...item,
    isActive: isSidebarPathActive(currentPath, item.url),
  }));

  const navGroups = [
    {
      title: "Build",
      icon: BracesIcon,
      items: [
        {
          title: "Integration",
          url: `${projectBaseUrl}/integration`,
          icon: BracesIcon,
          disabled: !activeProject,
        },
        {
          title: "API Keys",
          url: `${projectBaseUrl}/api-keys`,
          icon: KeyIcon,
          disabled: !activeProject,
        },
        {
          title: "Wallets",
          url: `${projectBaseUrl}/wallets`,
          icon: WalletIcon,
          disabled: !activeProject,
        },
        {
          title: "Playground",
          url: "/playground",
          icon: FlaskConicalIcon,
        },
        {
          title: "Project Playground",
          url: `${projectBaseUrl}/playground`,
          icon: FlaskConicalIcon,
          disabled: !activeProject,
        },
        ...(onOpenArc
          ? [
              {
                title: "Open in Velo Arc",
                url: "/arc",
                icon: BracesIcon,
                disabled: !canOpenArc,
                disabledReason: !activeProject
                  ? "Select a registered project to open Velo Arc"
                  : activeProject.status !== "registered"
                    ? "This project must be registered on Testnet to open Velo Arc"
                    : "Owner or editor access is required to open Velo Arc",
                onAction: canOpenArc ? onOpenArc : undefined,
              },
            ]
          : []),
        {
          title: "Docs",
          url: "/docs",
          icon: BookOpenIcon,
        },
      ],
    },
    {
      title: "Verify",
      icon: FileCheckIcon,
      items: [
        {
          title: "Contracts",
          url: `${projectBaseUrl}/contracts`,
          icon: FileCheckIcon,
          disabled: !activeProject,
        },
        {
          title: "Public Proof",
          url: publicProofUrl,
          icon: FileTextIcon,
          disabled: !activeProject?.slug,
        },
      ],
    },
    {
      title: "Observe",
      icon: ActivityIcon,
      items: [
        {
          title: "Events",
          url: `${projectBaseUrl}/events`,
          icon: ActivityIcon,
          disabled: !activeProject,
        },
        {
          title: "ContractOps",
          url: `${projectBaseUrl}/contractops`,
          icon: ActivityIcon,
          disabled: !activeProject,
        },
        {
          title: "Webhooks",
          url: `${projectBaseUrl}/webhooks`,
          icon: WebhookIcon,
          disabled: !activeProject,
        },
        {
          title: "Velo Logs",
          url: activeProject ? `${projectBaseUrl}/playground#project-history` : "/playground",
          icon: ActivityIcon,
          disabled: !activeProject,
        },
        {
          title: "Debug",
          url: "/debug",
          icon: TerminalIcon,
        },
      ],
    },
    {
      title: "Pay",
      icon: CreditCardIcon,
      items: [
        {
          title: "Payments",
          url: `${projectBaseUrl}/payments`,
          icon: CreditCardIcon,
          disabled: !activeProject,
        },
        {
          title: "Gas Station",
          url: gasUrl,
          icon: WalletIcon,
          disabled: !activeProjectId,
        },
      ],
    },
    {
      title: "Settle",
      icon: BanknoteIcon,
      items: [
        {
          title: "Settlement",
          url: `${projectBaseUrl}/settlement`,
          icon: BanknoteIcon,
          disabled: !activeProject,
        },
      ],
    },
  ]
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => isProjectOwner || !ownerOnlyNavItems.has(item.title))
        .map((item) => ({
          ...item,
          isActive: !item.disabled && isSidebarPathActive(currentPath, item.url),
        })),
      isActive: group.items.some(
        (item) =>
          !item.disabled &&
          (isProjectOwner || !ownerOnlyNavItems.has(item.title)) &&
          isSidebarPathActive(currentPath, item.url),
      ),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <ProjectSwitcher
          projects={projects}
          activeProjectId={activeProjectId}
          onSelectProject={onSelectProject}
          onCreateProject={onCreateProject}
        />
      </SidebarHeader>
      <SidebarContent className="gap-0">
        <NavMain
          items={navItems}
          groups={navGroups}
          onNavigate={onNavigate}
          onPrefetch={onPrefetch}
        />
      </SidebarContent>
      <SidebarFooter>
        {user ? (
          <NavUser
            user={user}
            onEditProfile={onEditProfile}
            onDisconnect={onDisconnect}
            feedbackUrl="/feedback"
            billingUrl="/billing"
            settingsUrl={settingsUrl}
            onNavigate={onNavigate}
          />
        ) : onConnect ? (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                onClick={onConnect}
                disabled={isConnecting}
                className="gap-2 text-zinc-600 hover:text-zinc-900"
              >
                <WalletIcon className="size-4" />
                <span>Connect Wallet</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        ) : null}
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
