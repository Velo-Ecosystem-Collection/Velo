import type { ContractOpsExtensionReceipt } from "@/features/projects/contract-ops-receipt-ui";
import type {
  GasExecutionDetailSnapshot,
  GasLogSnapshot,
  GasPolicySnapshot,
  GasRelayerRefreshResult,
  GasRelayerSnapshot,
  GasTelemetrySnapshot,
} from "@/features/projects/gas-ui";
import type { api } from "@repo/backend/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

export const GAS_E2E_STORAGE_KEY = "velo:e2e:gas-fixture";
const CONTRACT_OPS_WARNING_SETTINGS_STORAGE_KEY = "velo:e2e:contractops-warning-settings";
const CONTRACT_OPS_RECEIPTS_STORAGE_KEY = "velo:e2e:contractops-receipts";
const CONTRACT_OPS_SUBMISSION_COUNT_STORAGE_KEY = "velo:e2e:contractops-submission-count";
const checkoutFixtureExpiresAt = Date.now() + 30 * 60_000;

export type GasFixtureSession =
  | "owner"
  | "editor"
  | "viewer"
  | "nonmember"
  | "disconnected"
  | "settings-owner"
  | "settings-last-project";
export type GasFixtureProjectId = "project-gas-owner" | "project-gas-member";
export type GasFixtureScenario =
  | "default"
  | "existing-project-no-relayer"
  | "existing-project-config-error"
  | "managed-relayer"
  | "managed-relayer-context-mismatch"
  | "managed-allowlist-drift"
  | "managed-no-contracts"
  | "policy-denial"
  | "policy-read-error"
  | "activity-read-error"
  | "telemetry-read-error"
  | "contractops-empty"
  | "contractops-read-error"
  | "contractops-lifecycle"
  | "contractops-policy-denial"
  | "balance-failure"
  | "balance-account-not-found"
  | "balance-cooldown";

export type GasFixtureConfig = {
  session: GasFixtureSession;
  projectId: GasFixtureProjectId;
  scenario?: GasFixtureScenario;
  walletId?: string;
};

export type GasFixtureCall = {
  id: number;
  kind: "query" | "mutation" | "action";
  functionName: string;
  args: unknown;
  status: "pending" | "fulfilled" | "rejected";
};

type Listener = () => void;
type Completion = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };

type StoredPolicy = GasPolicySnapshot;

type FixtureProject = {
  _id: GasFixtureProjectId;
  name: string;
  slug: string;
  status: "registered";
  ownerAddress: string;
  paymentAccessActive: boolean;
  description: string;
};

type FixtureSession = {
  address: string | null;
  roleByProject: Partial<Record<GasFixtureProjectId, "owner" | "editor" | "viewer">>;
  ownerProjects: GasFixtureProjectId[];
};

type FixtureApiKey = {
  _id: string;
  _creationTime: number;
  label: string;
  prefix: string;
  purpose: "general" | "gas";
  paymentAnchor?: "inhouse" | "pdax";
  createdAt: number;
  lastUsedAt?: number;
  requestCount: number;
  revoked: boolean;
};

type FixtureMembership = {
  _id: string;
  walletAddress: string;
  role: "editor" | "viewer";
  createdAt: number;
  updatedAt: number;
};

type PaginationRecord = {
  functionName: string;
  args: { projectId: GasFixtureProjectId };
  visibleCount: number;
  nextCursor: string | null;
  initialCallId: number;
};

type ContractOpsFixtureTracker = {
  trackerId: string;
  projectContractId: string;
  contractId: string;
  network: "testnet";
  linkEligible: boolean;
  warningEvaluationPending: boolean;
  warnings: {
    instance?: { state: "active"; firstLowAt: number; lastLowAt: number; currentUntil: number };
    code?: { state: "active"; firstLowAt: number; lastLowAt: number; currentUntil: number };
  };
  latestAttempt?: {
    outcome: "success" | "instance_only" | "code_only" | "unavailable" | "unsupported";
    attemptedAt: number;
  };
  lastGoodInstance?: {
    liveUntilLedgerSeq: number;
    observedLedger: number;
    observedAt: number;
    wasmHash: string;
  };
  lastGoodCode?: {
    liveUntilLedgerSeq: number;
    observedLedger: number;
    observedAt: number;
    wasmHash: string;
  };
};

type ContractOpsWarningSettings = Record<
  GasFixtureProjectId,
  { thresholdLedgers: number | null; revision: number }
>;

type ContractOpsPreparationResult = FunctionReturnType<
  typeof api.contract_ops.action.prepareExtension
>;
type ContractOpsSubmissionResult = FunctionReturnType<
  typeof api.contract_ops.action.submitExtension
>;
type PreparedContractOpsExtension = Extract<ContractOpsPreparationResult, { status: "prepared" }>;
type ContractOpsReceiptStatus = ContractOpsExtensionReceipt["status"];
type ContractOpsReceiptRecord = Omit<ContractOpsExtensionReceipt, "preparationId" | "trackerId"> & {
  projectId: GasFixtureProjectId;
  preparationId: string;
  trackerId: string;
};
type ContractOpsPreparationContext = {
  projectId: GasFixtureProjectId;
  trackerId: string;
  contractId: string;
  prepared: PreparedContractOpsExtension;
};

const contractOpsReceiptStatuses: readonly ContractOpsReceiptStatus[] = [
  "pending",
  "duplicate",
  "confirmed",
  "failed",
  "rejected",
  "unknown",
  "not_sent",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isContractOpsObservation(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    Number.isSafeInteger(value.liveUntilLedgerSeq) &&
    Number.isSafeInteger(value.observedLedger) &&
    Number.isSafeInteger(value.observedAt) &&
    Number.isSafeInteger(value.remainingLedgers) &&
    typeof value.wasmHash === "string"
  );
}

function isContractOpsReceiptRecord(value: unknown): value is ContractOpsReceiptRecord {
  if (!isRecord(value) || !isContractOpsObservation(value.baseline)) return false;
  if (
    typeof value.preparationId !== "string" ||
    typeof value.trackerId !== "string" ||
    (value.projectId !== "project-gas-owner" && value.projectId !== "project-gas-member") ||
    typeof value.contractId !== "string" ||
    value.network !== "testnet" ||
    (value.entryKind !== "instance" && value.entryKind !== "code") ||
    typeof value.transactionHash !== "string" ||
    !contractOpsReceiptStatuses.includes(value.status as ContractOpsReceiptStatus)
  ) {
    return false;
  }
  if (value.inclusionLedger !== undefined && !Number.isSafeInteger(value.inclusionLedger)) {
    return false;
  }
  if (
    value.verifiedObservation !== undefined &&
    !isContractOpsObservation(value.verifiedObservation)
  ) {
    return false;
  }
  if (value.intent !== undefined) {
    if (
      !isRecord(value.intent) ||
      !Number.isSafeInteger(value.intent.extendTo) ||
      !Number.isSafeInteger(value.intent.simulationLedger) ||
      !Number.isSafeInteger(value.intent.inclusionFeeStroops) ||
      typeof value.intent.resourceFeeStroops !== "string" ||
      !/^\d+$/.test(value.intent.resourceFeeStroops) ||
      !Number.isSafeInteger(value.intent.totalFeeStroops)
    ) {
      return false;
    }
  }
  return true;
}

function readInitialContractOpsReceipts(): ContractOpsReceiptRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const stored: unknown = JSON.parse(
      window.sessionStorage.getItem(CONTRACT_OPS_RECEIPTS_STORAGE_KEY) ?? "[]",
    );
    return Array.isArray(stored) ? stored.filter(isContractOpsReceiptRecord) : [];
  } catch {
    return [];
  }
}

function readInitialContractOpsSubmissionCount(): number {
  if (typeof window === "undefined") return 0;
  try {
    const stored = Number(window.sessionStorage.getItem(CONTRACT_OPS_SUBMISSION_COUNT_STORAGE_KEY));
    return Number.isSafeInteger(stored) && stored >= 0 ? stored : 0;
  } catch {
    return 0;
  }
}

const OWNER_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const EDITOR_ADDRESS = "GDJI5PQTBNDY3RHOV7WXGOMAL2S54WQRS6ZOKHOE7BNMFO7GCAH7TR5R";
const VIEWER_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHH";
const NONMEMBER_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHJ";

const projects: Record<GasFixtureProjectId, FixtureProject> = {
  "project-gas-owner": {
    _id: "project-gas-owner",
    name: "Owner Gas Project",
    slug: "owner-gas-project",
    status: "registered",
    ownerAddress: OWNER_ADDRESS,
    paymentAccessActive: false,
    description: "Owner Gas fixture project description.",
  },
  "project-gas-member": {
    _id: "project-gas-member",
    name: "Member-only Gas Project",
    slug: "member-only-gas-project",
    status: "registered",
    ownerAddress: OWNER_ADDRESS,
    paymentAccessActive: false,
    description: "Member Gas fixture project description.",
  },
};

const sessions: Record<GasFixtureSession, FixtureSession> = {
  owner: {
    address: OWNER_ADDRESS,
    roleByProject: { "project-gas-owner": "owner" },
    ownerProjects: ["project-gas-owner"],
  },
  editor: {
    address: EDITOR_ADDRESS,
    roleByProject: { "project-gas-owner": "editor" },
    ownerProjects: [],
  },
  viewer: {
    address: VIEWER_ADDRESS,
    roleByProject: { "project-gas-member": "viewer" },
    ownerProjects: [],
  },
  nonmember: {
    address: NONMEMBER_ADDRESS,
    roleByProject: {},
    ownerProjects: [],
  },
  disconnected: {
    address: null,
    roleByProject: {},
    ownerProjects: [],
  },
  "settings-owner": {
    address: OWNER_ADDRESS,
    roleByProject: { "project-gas-owner": "owner", "project-gas-member": "owner" },
    ownerProjects: ["project-gas-owner", "project-gas-member"],
  },
  "settings-last-project": {
    address: OWNER_ADDRESS,
    roleByProject: { "project-gas-owner": "owner" },
    ownerProjects: ["project-gas-owner"],
  },
};

const VALID_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const SECOND_VALID_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2ZMN";
const OBSERVED_AT = Date.parse("2026-09-16T12:00:00.000Z");
const RELAYER_PUBLIC_KEY = "GA54SPC34JL3I57ENALTO2V26XOFFG4VGQLFQXDGF6KJ5TJY7ODY56ST";
const INNER_HASH = "a".repeat(64);
const OUTER_HASH = "b".repeat(64);

const policies: Record<GasFixtureProjectId, StoredPolicy> = {
  "project-gas-owner": {
    enabled: true,
    network: "testnet",
    dailyCapStroops: "200000000",
    dailyReservedStroops: "7500000",
    dailyWindowKey: "2026-09-16",
    walletHourlyLimit: 60,
    allowedContractIds: [VALID_CONTRACT_ID],
    createdAt: OBSERVED_AT - 86_400_000,
    updatedAt: OBSERVED_AT,
  },
  "project-gas-member": {
    enabled: true,
    network: "testnet",
    dailyCapStroops: "100000000",
    dailyReservedStroops: "0",
    dailyWindowKey: "2026-09-16",
    walletHourlyLimit: 30,
    allowedContractIds: [],
    createdAt: OBSERVED_AT - 86_400_000,
    updatedAt: OBSERVED_AT,
  },
};

const relayers: Record<GasFixtureProjectId, GasRelayerSnapshot> = {
  "project-gas-owner": {
    publicKey: RELAYER_PUBLIC_KEY,
    network: "testnet",
    status: "active",
    balanceStroops: "42000000",
    balanceUpdatedAt: OBSERVED_AT,
    createdAt: OBSERVED_AT - 86_400_000,
    updatedAt: OBSERVED_AT,
  },
  "project-gas-member": {
    publicKey: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAARM2",
    network: "testnet",
    status: "active",
    balanceStroops: "0",
    balanceUpdatedAt: OBSERVED_AT,
    createdAt: OBSERVED_AT - 86_400_000,
    updatedAt: OBSERVED_AT,
  },
};

function logFor(index: number): GasLogSnapshot {
  const requestId = `gas-e2e-${String(index + 1).padStart(3, "0")}`;
  const lifecycle: GasLogSnapshot["lifecycle"] =
    index === 0
      ? "succeeded"
      : index === 1
        ? "submitted"
        : index === 2
          ? "submission_unknown"
          : index === 3
            ? "rejected"
            : index === 4
              ? "expired"
              : "failed";
  const isRejected = lifecycle === "rejected";

  return {
    requestId,
    transactionHash: isRejected ? null : index === 0 ? INNER_HASH : `${index}`.repeat(64),
    sourceWallet: isRejected ? "G-E2E-REJECTED-WALLET" : `G-E2E-SOURCE-${index + 1}`,
    targetContractIds: isRejected ? null : [VALID_CONTRACT_ID],
    innerMaxFeeStroops: isRejected ? null : "100000",
    reservedStroops: isRejected ? null : "100100",
    actualFeeStroops: index === 0 ? "12345678" : index === 4 ? "0" : isRejected ? null : null,
    decisionCode: isRejected ? "rejected" : "reserved",
    rejectionCode: isRejected ? "contract_not_whitelisted" : null,
    lifecycle,
    expiresAt: OBSERVED_AT + 900_000 - index * 60_000,
    createdAt: OBSERVED_AT - index * 60_000,
    updatedAt: OBSERVED_AT - index * 55_000,
  };
}

const activityLogs = Array.from({ length: 40 }, (_, index) => logFor(index));

const executionDetails: Record<string, GasExecutionDetailSnapshot> = {
  "gas-e2e-001": {
    object: "gas_submit_result",
    requestId: "gas-e2e-001",
    transactionHash: INNER_HASH,
    outerTransactionHash: OUTER_HASH,
    status: "succeeded",
    reservedStroops: "100100",
    actualFeeStroops: "12345678",
    expiresAt: "2026-09-16T12:15:00.000Z",
    reconciliationRequired: false,
  },
  "gas-e2e-002": {
    object: "gas_submit_result",
    requestId: "gas-e2e-002",
    transactionHash: "2".repeat(64),
    outerTransactionHash: null,
    status: "submitted",
    reservedStroops: "100100",
    actualFeeStroops: null,
    expiresAt: "2026-09-16T12:14:00.000Z",
    reconciliationRequired: true,
  },
  "gas-e2e-003": {
    object: "gas_submit_result",
    requestId: "gas-e2e-003",
    transactionHash: "3".repeat(64),
    outerTransactionHash: "not-a-validated-hash",
    status: "submission_unknown",
    reservedStroops: "100100",
    actualFeeStroops: null,
    expiresAt: "2026-09-16T12:13:00.000Z",
    reconciliationRequired: true,
  },
};

function dayKeys(reportingDayKey: string): string[] {
  const start = new Date(`${reportingDayKey}T00:00:00.000Z`);
  return Array.from({ length: 7 }, (_, index) => {
    const day = new Date(start);
    day.setUTCDate(day.getUTCDate() - (6 - index));
    return day.toISOString().slice(0, 10);
  });
}

function telemetryFor(
  reportingDayKey: string,
  projectId: GasFixtureProjectId,
  updateVersion: number,
): GasTelemetrySnapshot {
  const currentFee = projectId === "project-gas-owner" ? 12_345_678 + updateVersion : 0;
  const history = dayKeys(reportingDayKey).map((day, index) => ({
    reportingDayKey: day,
    confirmedFeeStroops: index === 0 ? null : index === 1 ? "0" : String(currentFee),
    sourceUpdatedAt: index === 0 ? null : OBSERVED_AT,
  }));
  return {
    reportingDayKey,
    confirmedFeeStroops: String(currentFee),
    outstandingHoldsStroops: projectId === "project-gas-owner" ? "2500000" : "0",
    effectiveUsageStroops: projectId === "project-gas-owner" ? String(currentFee + 2_500_000) : "0",
    policyCapStroops: policies[projectId].dailyCapStroops,
    availability: "available",
    reasonCode: null,
    accountingBlockReason: null,
    sourceUpdatedAt: OBSERVED_AT,
    historyCompleteness: "partial",
    history,
  };
}

function readInitialConfig(): GasFixtureConfig {
  if (typeof window === "undefined") {
    return { session: "disconnected", projectId: "project-gas-owner", scenario: "default" };
  }

  try {
    const stored = JSON.parse(
      window.localStorage.getItem(GAS_E2E_STORAGE_KEY) ?? "null",
    ) as Partial<GasFixtureConfig>;
    if (
      (stored.session === "owner" ||
        stored.session === "editor" ||
        stored.session === "viewer" ||
        stored.session === "nonmember" ||
        stored.session === "disconnected" ||
        stored.session === "settings-owner" ||
        stored.session === "settings-last-project") &&
      (stored.projectId === "project-gas-owner" || stored.projectId === "project-gas-member")
    ) {
      return {
        session: stored.session,
        projectId: stored.projectId,
        scenario: stored.scenario ?? "default",
      };
    }
  } catch {
    // Invalid test storage uses the safe disconnected default.
  }

  return { session: "disconnected", projectId: "project-gas-owner", scenario: "default" };
}

function readInitialContractOpsWarningSettings(): ContractOpsWarningSettings {
  const defaults: ContractOpsWarningSettings = {
    "project-gas-owner": { thresholdLedgers: null, revision: 0 },
    "project-gas-member": { thresholdLedgers: 20_000, revision: 1 },
  };
  if (typeof window === "undefined") return defaults;

  try {
    const stored = JSON.parse(
      window.localStorage.getItem(CONTRACT_OPS_WARNING_SETTINGS_STORAGE_KEY) ?? "null",
    ) as Partial<
      Record<GasFixtureProjectId, { thresholdLedgers?: unknown; revision?: unknown }>
    > | null;
    if (!stored) return defaults;

    const settings = { ...defaults };
    for (const projectId of ["project-gas-owner", "project-gas-member"] as const) {
      const value = stored[projectId];
      if (
        value &&
        (value.thresholdLedgers === null ||
          (typeof value.thresholdLedgers === "number" &&
            Number.isSafeInteger(value.thresholdLedgers) &&
            value.thresholdLedgers >= 0 &&
            value.thresholdLedgers <= 1_000_000)) &&
        typeof value.revision === "number" &&
        Number.isSafeInteger(value.revision) &&
        value.revision >= 0
      ) {
        settings[projectId] = {
          thresholdLedgers: value.thresholdLedgers,
          revision: value.revision,
        };
      }
    }
    return settings;
  } catch {
    return defaults;
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isExistingProjectWithoutRelayerScenario(scenario: GasFixtureScenario | undefined) {
  return scenario === "existing-project-no-relayer" || scenario === "existing-project-config-error";
}

export class GasFixtureStore {
  private config: GasFixtureConfig = readInitialConfig();
  private readonly listeners = new Set<Listener>();
  private readonly queries = new Map<string, number>();
  private readonly pagination = new Map<string, PaginationRecord>();
  private readonly pending = new Map<number, Completion>();
  private readonly retiredCalls = new Map<number, GasFixtureCall>();
  private readonly calls: GasFixtureCall[] = [];
  private revision = 0;
  private callId = 0;
  private signTransactionCount = 0;
  private submissionAttemptCount = readInitialContractOpsSubmissionCount();
  private deferNextSigningRequest = false;
  private updateVersion = 0;
  private retiredProjectIds = new Set<GasFixtureProjectId>();
  private managedPolicyEnabled = this.config.scenario === "managed-allowlist-drift";
  private managedPolicyAllowedContractIds: string[] = this.managedPolicyEnabled
    ? [VALID_CONTRACT_ID]
    : [];
  private managedRelayerStatus: GasRelayerSnapshot["status"] = "active";
  private apiKeys: Record<GasFixtureProjectId, FixtureApiKey[]> = {
    "project-gas-owner": [],
    "project-gas-member": [],
  };
  private memberships: Record<GasFixtureProjectId, FixtureMembership[]> = {
    "project-gas-owner": [],
    "project-gas-member": [],
  };
  private existingProjectProvisioningState: "not_configured" | "pending" | "ready" =
    "not_configured";
  private generatedRelayerReady = false;
  private existingProjectManualRelayerReady = false;
  private contractOpsLifecycleTrackers: ContractOpsFixtureTracker[] = [];
  private contractOpsRefreshCount = 0;
  private contractOpsReceipts = readInitialContractOpsReceipts();
  private contractOpsPreparations = new Map<string, ContractOpsPreparationContext>();
  private contractOpsWarningSettings = readInitialContractOpsWarningSettings();
  private connectionCount = 1;
  private isConnected = this.config.session !== "disconnected";

  readonly subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getRevision = () => this.revision;

  getConfig(): GasFixtureConfig {
    return { ...this.config };
  }

  getCalls(): GasFixtureCall[] {
    return clone(this.calls);
  }

  getSignTransactionCount(): number {
    return this.signTransactionCount;
  }

  getSubmissionAttemptCount(): number {
    return this.submissionAttemptCount;
  }

  getConnectionState() {
    return {
      isWebSocketConnected: this.isConnected,
      hasEverConnected: this.isConnected || this.connectionCount > 1,
      connectionCount: this.connectionCount,
    };
  }

  configure(next: Partial<GasFixtureConfig> & Pick<GasFixtureConfig, "session">) {
    this.config = {
      ...this.config,
      ...next,
      projectId: next.projectId ?? this.config.projectId,
      scenario: next.scenario ?? "default",
    };
    this.isConnected = this.config.session !== "disconnected";
    this.connectionCount = 1;
    this.signTransactionCount = 0;
    this.submissionAttemptCount = 0;
    this.contractOpsReceipts = [];
    this.contractOpsPreparations.clear();
    window.sessionStorage.removeItem(CONTRACT_OPS_RECEIPTS_STORAGE_KEY);
    window.sessionStorage.removeItem(CONTRACT_OPS_SUBMISSION_COUNT_STORAGE_KEY);
    this.updateVersion = 0;
    this.retiredProjectIds.clear();
    this.managedPolicyEnabled = this.config.scenario === "managed-allowlist-drift";
    this.managedPolicyAllowedContractIds = this.managedPolicyEnabled ? [VALID_CONTRACT_ID] : [];
    this.managedRelayerStatus = "active";
    this.apiKeys = { "project-gas-owner": [], "project-gas-member": [] };
    this.memberships = { "project-gas-owner": [], "project-gas-member": [] };
    this.existingProjectProvisioningState = "not_configured";
    this.generatedRelayerReady = false;
    this.existingProjectManualRelayerReady = false;
    this.contractOpsLifecycleTrackers = [];
    this.contractOpsRefreshCount = 0;
    this.contractOpsWarningSettings = {
      "project-gas-owner": { thresholdLedgers: null, revision: 0 },
      "project-gas-member": { thresholdLedgers: 20_000, revision: 1 },
    };
    window.localStorage.removeItem(CONTRACT_OPS_WARNING_SETTINGS_STORAGE_KEY);
    this.queries.clear();
    this.pagination.clear();
    for (const call of this.calls) {
      if (call.status === "pending" && this.pending.has(call.id)) {
        this.retiredCalls.set(call.id, call);
      }
    }
    this.calls.length = 0;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(GAS_E2E_STORAGE_KEY, JSON.stringify(this.config));
    }
    this.notify();
  }

  setScenario(scenario: GasFixtureScenario) {
    this.config = { ...this.config, scenario };
    this.existingProjectProvisioningState = "not_configured";
    this.generatedRelayerReady = false;
    this.existingProjectManualRelayerReady = false;
    this.queries.clear();
    this.pagination.clear();
    if (typeof window !== "undefined") {
      window.localStorage.setItem(GAS_E2E_STORAGE_KEY, JSON.stringify(this.config));
    }
    this.notify();
  }

  setConnection(connected: boolean) {
    if (connected && !this.isConnected) this.connectionCount += 1;
    this.isConnected = connected;
    this.notify();
  }

  simulateReactiveUpdate() {
    this.updateVersion += 1;
    this.notify();
  }

  simulateStoredPolicyUpdate() {
    const projectId = this.config.projectId;
    policies[projectId] = {
      ...policies[projectId],
      dailyCapStroops: (BigInt(policies[projectId].dailyCapStroops) + 10_000_000n).toString(),
      updatedAt: Date.now(),
    };
    this.notify();
  }

  simulateProvisioningCommit() {
    if (this.config.scenario !== "existing-project-no-relayer") {
      throw new Error("Provisioning commit is only available in the no-relayer fixture");
    }
    this.existingProjectProvisioningState = "ready";
    this.generatedRelayerReady = true;
    this.existingProjectManualRelayerReady = false;
    relayers[this.config.projectId] = {
      ...relayers[this.config.projectId],
      status: "active",
      balanceStroops: null,
      balanceUpdatedAt: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.notify();
  }

  getWalletSnapshot() {
    const session = sessions[this.config.session];
    const connected = session.address !== null;
    return {
      address: session.address,
      identityType: connected ? ("classic" as const) : null,
      walletId: connected ? (this.config.walletId ?? "gas-e2e-wallet") : null,
      walletName: connected ? "Simulated test wallet" : null,
      status: connected ? ("connected" as const) : ("disconnected" as const),
      error: null,
      errorCode: null,
      supportedWallets: connected
        ? [
            {
              id: this.config.walletId ?? "gas-e2e-wallet",
              name: "Simulated test wallet",
              isAvailable: true,
            },
          ]
        : [],
      staleAddress: null,
      passkeyAccounts: [],
      passkeyEnabled: false,
    };
  }

  disconnect() {
    this.configure({ session: "disconnected" });
  }

  connect() {
    this.configure({ session: "owner", projectId: "project-gas-owner" });
    return Promise.resolve();
  }

  signTransaction(xdr: string) {
    this.signTransactionCount += 1;
    const callId = this.record("action", "wallet/signTransaction", { xdr });
    return new Promise<string>((resolve, reject) => {
      if (!this.deferNextSigningRequest) {
        this.updateCall(callId, "fulfilled");
        resolve(`${xdr}-signed`);
        return;
      }

      this.deferNextSigningRequest = false;
      this.pending.set(callId, {
        resolve: (value) => {
          this.updateCall(callId, "fulfilled");
          resolve(typeof value === "string" ? value : `${xdr}-signed`);
        },
        reject: (reason) => {
          this.updateCall(callId, "rejected");
          reject(reason);
        },
      });
    });
  }

  deferNextSigning() {
    this.deferNextSigningRequest = true;
  }

  signMessage(message: string) {
    return Promise.resolve(message);
  }

  useQuery(functionName: string, args: unknown): unknown {
    const key = this.queryKey(functionName, args);
    if (!this.queries.has(key)) {
      this.record("query", functionName, args);
      this.queries.set(key, this.callId);
    }
    return this.queryValue(functionName, args);
  }

  query(functionName: string, args: unknown): Promise<unknown> {
    if (functionName !== "gas/queries:listLogsPage") {
      throw new Error(`Unexpected Gas E2E fixture query: ${functionName}`);
    }

    this.record("query", functionName, args);
    if (this.config.scenario === "activity-read-error") {
      throw new Error("fixture activity provider failure");
    }

    const projectId = this.projectIdFromArgs(args);
    const role = projectId ? sessions[this.config.session].roleByProject[projectId] : undefined;
    if (!projectId || !role) {
      throw new Error("Gas E2E fixture query requires project access");
    }

    const paginationOpts = (
      args as {
        paginationOpts?: { numItems?: number; cursor?: string | null };
      }
    ).paginationOpts;
    const numItems = paginationOpts?.numItems;
    if (!Number.isSafeInteger(numItems) || (numItems as number) < 1) {
      throw new Error("Gas E2E fixture query requires a positive page size");
    }

    const cursor = paginationOpts?.cursor ?? null;
    const offset = cursor === null ? 0 : Number(/^cursor:(\d+)$/.exec(cursor)?.[1]);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error("Gas E2E fixture query received an invalid page cursor");
    }

    const logs = this.logsFor(projectId);
    const page = logs.slice(offset, offset + (numItems as number));
    const nextOffset = offset + page.length;
    return Promise.resolve({
      page,
      isDone: nextOffset >= logs.length,
      continueCursor: `cursor:${nextOffset}`,
    });
  }

  usePaginatedQuery(
    functionName: string,
    args: { projectId: GasFixtureProjectId },
    initialNumItems: number,
  ) {
    const key = this.queryKey(functionName, args);
    let page = this.pagination.get(key);
    if (functionName === "contract_ops/query:listByProject") {
      if (!page) {
        const initialCallId = this.record("query", functionName, {
          ...args,
          paginationOpts: { numItems: initialNumItems, cursor: null, id: this.callId + 1 },
        });
        page = {
          functionName,
          args,
          visibleCount: initialNumItems,
          nextCursor: `cursor:${initialNumItems}`,
          initialCallId,
        };
        this.pagination.set(key, page);
      }
      if (this.config.scenario === "contractops-read-error") {
        throw new Error("fixture tracker provider failure");
      }
      const rows = this.contractOpsTrackersFor(args.projectId);
      const visibleRows = rows.slice(0, page.visibleCount);
      return {
        results: visibleRows,
        status:
          page.visibleCount >= rows.length ? ("Exhausted" as const) : ("CanLoadMore" as const),
        isLoading: false,
        loadMore: (numItems: number) => this.loadMoreContractOps(key, numItems),
      };
    }
    if (functionName === "contract_ops/query:listExtensionReceiptsByProject") {
      if (!page) {
        const initialCallId = this.record("query", functionName, {
          ...args,
          paginationOpts: { numItems: initialNumItems, cursor: null, id: this.callId + 1 },
        });
        page = {
          functionName,
          args,
          visibleCount: initialNumItems,
          nextCursor: `cursor:${initialNumItems}`,
          initialCallId,
        };
        this.pagination.set(key, page);
      }
      const role = sessions[this.config.session].roleByProject[args.projectId];
      const rows = role ? this.contractOpsReceiptsFor(args.projectId) : [];
      const visibleRows = rows.slice(0, page.visibleCount);
      return {
        results: visibleRows as unknown as ContractOpsExtensionReceipt[],
        status:
          page.visibleCount >= rows.length ? ("Exhausted" as const) : ("CanLoadMore" as const),
        isLoading: false,
        loadMore: (numItems: number) => this.loadMoreContractOpsReceipts(key, numItems),
      };
    }
    if (!page) {
      const initialCallId = this.record("query", functionName, {
        ...args,
        paginationOpts: { numItems: initialNumItems, cursor: null, id: this.callId + 1 },
      });
      page = {
        functionName,
        args,
        visibleCount: initialNumItems,
        nextCursor: `cursor:${initialNumItems}`,
        initialCallId,
      };
      this.pagination.set(key, page);
    }

    if (this.config.scenario === "activity-read-error") {
      throw new Error("fixture activity provider failure");
    }

    const logs = this.logsFor(args.projectId);
    const visibleLogs = logs.slice(0, page.visibleCount);
    const status =
      page.visibleCount >= logs.length
        ? "Exhausted"
        : page.visibleCount === initialNumItems
          ? "CanLoadMore"
          : "CanLoadMore";

    return {
      results: visibleLogs,
      status,
      isLoading: false,
      loadMore: (numItems: number) => this.loadMore(key, numItems),
    } as const;
  }

  loadMore(key: string, numItems: number) {
    const page = this.pagination.get(key);
    if (!page || page.visibleCount >= this.logsFor(page.args.projectId).length) return;
    const nextVisibleCount = Math.min(
      page.visibleCount + numItems,
      this.logsFor(page.args.projectId).length,
    );
    this.record("query", page.functionName, {
      ...page.args,
      paginationOpts: {
        numItems,
        cursor: page.nextCursor,
        id: page.initialCallId,
      },
    });
    page.visibleCount = nextVisibleCount;
    page.nextCursor = `cursor:${nextVisibleCount}`;
    this.notify();
  }

  private loadMoreContractOps(key: string, numItems: number) {
    const page = this.pagination.get(key);
    if (!page) return;
    const projectId = page.args.projectId;
    const trackerCount = this.contractOpsTrackersFor(projectId).length;
    if (page.visibleCount >= trackerCount) return;
    const nextVisibleCount = Math.min(page.visibleCount + numItems, trackerCount);
    this.record("query", page.functionName, {
      ...page.args,
      paginationOpts: {
        numItems,
        cursor: page.nextCursor,
        id: page.initialCallId,
      },
    });
    page.visibleCount = nextVisibleCount;
    page.nextCursor = `cursor:${nextVisibleCount}`;
    this.notify();
  }

  private loadMoreContractOpsReceipts(key: string, numItems: number) {
    const page = this.pagination.get(key);
    if (!page) return;
    const rows = this.contractOpsReceiptsFor(page.args.projectId);
    const nextVisibleCount = Math.min(page.visibleCount + numItems, rows.length);
    this.record("query", page.functionName, {
      ...page.args,
      paginationOpts: {
        numItems,
        cursor: page.nextCursor,
        id: page.initialCallId,
      },
    });
    page.visibleCount = nextVisibleCount;
    page.nextCursor = `cursor:${nextVisibleCount}`;
    this.notify();
  }

  dispatchMutation(functionName: string, args: unknown): Promise<unknown> {
    const callId = this.record("mutation", functionName, args);
    return new Promise((resolve, reject) => {
      this.pending.set(callId, {
        resolve: (value) => {
          this.updateCall(callId, "fulfilled");
          resolve(value);
        },
        reject: (reason) => {
          this.updateCall(callId, "rejected");
          reject(reason);
        },
      });
    });
  }

  dispatchAction(functionName: string, args: unknown): Promise<unknown> {
    const callId = this.record("action", functionName, args);
    if (functionName === "contract_ops/action:submitExtension" && isRecord(args)) {
      const preparationId = args.preparationId;
      const context =
        typeof preparationId === "string"
          ? this.contractOpsPreparations.get(preparationId)
          : undefined;
      if (context) this.upsertContractOpsReceipt(this.makeContractOpsReceipt(context, "unknown"));
    }
    return new Promise((resolve, reject) => {
      this.pending.set(callId, {
        resolve: (value) => {
          this.updateCall(callId, "fulfilled");
          resolve(value);
        },
        reject: (reason) => {
          this.updateCall(callId, "rejected");
          reject(reason);
        },
      });
    });
  }

  resolveNext(functionName?: string, value?: unknown) {
    const call = [...this.calls, ...this.retiredCalls.values()].find(
      (candidate) =>
        candidate.status === "pending" &&
        this.pending.has(candidate.id) &&
        (functionName === undefined || candidate.functionName === functionName),
    );
    if (!call) throw new Error(`No pending fixture call for ${functionName ?? "any function"}`);
    const completion = this.pending.get(call.id);
    this.pending.delete(call.id);
    if (
      (call.functionName === "gas/mutations:updatePolicy" &&
        this.config.scenario === "policy-denial") ||
      (call.functionName === "contract_ops/mutation:updateWarningSettings" &&
        this.config.scenario === "contractops-policy-denial")
    ) {
      completion?.reject({ data: { code: "daily_cap_below_effective_usage" } });
    } else {
      const result = value ?? this.defaultCompletion(call);
      this.applyContractOpsActionResult(call, result);
      completion?.resolve(result);
    }
    this.retiredCalls.delete(call.id);
    this.notify();
  }

  rejectNext(
    functionName?: string,
    message = "fixture completion rejected",
    code?: "WALLET_REJECTED" | "WALLET_STALE_SESSION" | "WALLET_NOT_CONNECTED",
  ) {
    const call = [...this.calls, ...this.retiredCalls.values()].find(
      (candidate) =>
        candidate.status === "pending" &&
        this.pending.has(candidate.id) &&
        (functionName === undefined || candidate.functionName === functionName),
    );
    if (!call) throw new Error(`No pending fixture call for ${functionName ?? "any function"}`);
    const completion = this.pending.get(call.id);
    this.pending.delete(call.id);
    completion?.reject(code ? Object.assign(new Error(message), { code }) : new Error(message));
    this.retiredCalls.delete(call.id);
    this.notify();
  }

  private queryValue(functionName: string, args: unknown): unknown {
    const config = this.config;
    const projectId = this.projectIdFromArgs(args);
    const session = sessions[config.session];
    const role = projectId ? session.roleByProject[projectId] : undefined;

    switch (functionName) {
      case "payment_intents/queries:getPaymentIntent": {
        if (
          typeof args !== "object" ||
          args === null ||
          !("paymentIntentId" in args) ||
          args.paymentIntentId !== "checkout-wallet-fixture"
        )
          return null;

        return {
          status: "created",
          anchor: "in_house",
          expiresAt: checkoutFixtureExpiresAt,
          updatedAt: checkoutFixtureExpiresAt - 30 * 60_000,
          receiverAddress: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
          merchantName: "Checkout Wallet Fixture",
          amount: "10",
          asset: "native",
        };
      }
      case "projects/query:listByOwner":
        return this.ownerProjectsFor(config.session).map((id) =>
          this.projectForSettingsFixture(id, config.session),
        );
      case "users/query:getByWallet":
        return session.address
          ? {
              _id: `user-${config.session}`,
              walletAddress: session.address,
              name: `${config.session.charAt(0).toUpperCase()}${config.session.slice(1)} operator`,
              email: `${config.session}@gas-e2e.test`,
              avatarUrl: undefined,
            }
          : null;
      case "playground_projects/queries:getMyAccess":
        return role ? { role } : null;
      case "playground_projects/queries:listMembers":
        return projectId && role === "owner"
          ? [
              {
                _id: null,
                walletAddress: projects[projectId].ownerAddress,
                role: "owner" as const,
                createdAt: OBSERVED_AT,
              },
              ...clone(this.memberships[projectId]),
            ]
          : [];
      case "projects/query:getById":
        return projectId && role && !this.retiredProjectIds.has(projectId)
          ? {
              ...this.projectForSettingsFixture(projectId, config.session),
              isOwner: role === "owner",
              role,
            }
          : null;
      case "contract_ops/query:getWarningSettings":
        return projectId && role ? clone(this.contractOpsWarningSettings[projectId]) : null;
      case "project_contracts/query:listByProject":
        return projectId && role && !config.session.startsWith("settings-")
          ? [
              {
                _id: `project-contract-${projectId}-active`,
                projectId,
                contractId: VALID_CONTRACT_ID,
                status: "active",
                createdAt: OBSERVED_AT,
                updatedAt: OBSERVED_AT,
              },
              {
                _id: `project-contract-${projectId}-pending`,
                projectId,
                contractId: SECOND_VALID_CONTRACT_ID,
                status: "pending_add",
                createdAt: OBSERVED_AT,
                updatedAt: OBSERVED_AT,
              },
            ]
          : null;
      case "projects/query:listApiKeys":
        return clone(projectId ? this.apiKeys[projectId] : []);
      case "gas/queries:getPolicy":
        if (config.scenario === "policy-read-error") {
          throw new Error("fixture policy provider failure");
        }
        if (
          isExistingProjectWithoutRelayerScenario(config.scenario) &&
          !this.managedPolicyEnabled
        ) {
          return null;
        }
        return projectId && role ? clone(policies[projectId]) : null;
      case "gas/queries:getRelayerAccount":
        if (!projectId || !role) return null;
        if (
          isExistingProjectWithoutRelayerScenario(config.scenario) &&
          !this.generatedRelayerReady &&
          !this.existingProjectManualRelayerReady
        ) {
          return null;
        }
        return clone(relayers[projectId]);
      case "gas/queries:getProvisioningStatus":
        if (!projectId || !role) return null;
        if (config.scenario === "existing-project-config-error") {
          return {
            state: "failed",
            managed: true,
            publicKey: null,
            relayerStatus: null,
            deploymentContextMatches: null,
            errorCode: "configuration_unavailable",
          };
        }
        if (config.scenario === "existing-project-no-relayer") {
          if (this.existingProjectManualRelayerReady) {
            return {
              state: "ready",
              managed: false,
              publicKey: relayers[projectId].publicKey,
              relayerStatus: relayers[projectId].status,
              deploymentContextMatches: null,
              errorCode: null,
            };
          }
          return this.existingProjectProvisioningState === "ready"
            ? {
                state: "ready",
                managed: true,
                publicKey: relayers[projectId].publicKey,
                relayerStatus: this.managedRelayerStatus,
                deploymentContextMatches: true,
                errorCode: null,
              }
            : {
                state: this.existingProjectProvisioningState,
                managed: this.existingProjectProvisioningState === "pending",
                publicKey: null,
                relayerStatus: null,
                deploymentContextMatches: null,
                errorCode: null,
              };
        }
        if (config.scenario === "managed-relayer-context-mismatch") {
          return {
            state: "ready",
            managed: true,
            publicKey: relayers[projectId].publicKey,
            relayerStatus: this.managedRelayerStatus,
            deploymentContextMatches: false,
            errorCode: null,
          };
        }
        return this.config.scenario === "managed-relayer" ||
          this.config.scenario === "managed-allowlist-drift" ||
          this.config.scenario === "managed-no-contracts"
          ? {
              state: "ready",
              managed: true,
              publicKey: relayers[projectId].publicKey,
              relayerStatus: this.managedRelayerStatus,
              deploymentContextMatches: true,
              errorCode: null,
            }
          : {
              state: relayers[projectId] ? "ready" : "not_configured",
              managed: false,
              publicKey: relayers[projectId]?.publicKey ?? null,
              relayerStatus: relayers[projectId]?.status ?? null,
              deploymentContextMatches: null,
              errorCode: null,
            };
      case "gas/queries:getManagedActivationReview":
        return role === "owner"
          ? {
              dailyCapStroops: "100000000",
              walletHourlyLimit: 100,
              activeContractIds:
                this.config.scenario === "managed-no-contracts"
                  ? []
                  : this.config.scenario === "managed-allowlist-drift"
                    ? [VALID_CONTRACT_ID, SECOND_VALID_CONTRACT_ID]
                    : [VALID_CONTRACT_ID],
              allowedContractIds: [...this.managedPolicyAllowedContractIds],
              policyEnabled: this.managedPolicyEnabled,
            }
          : null;
      case "gas/queries:getFundingStatus":
      case "gas/queries:getFaucetStatus":
      case "gas/queries:getWithdrawalStatus":
        return null;
      case "gas/queries:getRelayerFundsForOwner":
        return role === "owner"
          ? {
              projectName: projects[projectId!].name,
              retired: this.retiredProjectIds.has(projectId!),
              managed:
                this.config.scenario === "managed-relayer" ||
                this.config.scenario === "managed-allowlist-drift" ||
                this.config.scenario === "managed-no-contracts",
              publicKey: relayers[projectId!]?.publicKey ?? null,
              status: relayers[projectId!]?.status ?? null,
              balanceStroops: relayers[projectId!]?.balanceStroops ?? null,
              balanceUpdatedAt: relayers[projectId!]?.balanceUpdatedAt ?? null,
            }
          : null;
      case "gas/queries:getTelemetry":
        if (config.scenario === "telemetry-read-error") {
          throw new Error("fixture telemetry provider failure");
        }
        return projectId && role
          ? telemetryFor(this.telemetryDayFromArgs(args), projectId, this.updateVersion)
          : null;
      case "gas/queries:getExecutionDetail": {
        const requestId = this.stringFromArgs(args, "requestId");
        return requestId ? clone(executionDetails[requestId] ?? null) : null;
      }
      default:
        if (
          config.session.startsWith("settings-") &&
          functionName === "project_contracts/query:listByProject"
        ) {
          return [];
        }
        if (
          config.session.startsWith("settings-") &&
          functionName === "contract_events/query:listByProject"
        ) {
          return {
            events: [],
            poller: {
              status: "idle",
              lastLedger: undefined,
              lastRunAt: undefined,
              errorMessage: undefined,
            },
          };
        }
        if (
          config.session.startsWith("settings-") &&
          functionName === "webhook_endpoints/query:getSummary"
        ) {
          return {
            configured: false,
            enabled: false,
            recentDeliveries: 0,
            successfulDeliveries: 0,
            failedDeliveries: 0,
          };
        }
        if (
          config.session.startsWith("settings-") &&
          functionName === "payment_intents/queries:getProjectStats"
        ) {
          return {
            volumes: [],
            counts: { total: 0, paid: 0, pending: 0, failed: 0, created: 0 },
            webhooks: { totalDeliveries: 0, successRate: 100, averageLatency: 0 },
          };
        }
        throw new Error(`Unexpected Gas E2E fixture query: ${functionName}`);
    }
  }

  private contractOpsTrackersFor(projectId: GasFixtureProjectId): ContractOpsFixtureTracker[] {
    if (this.config.scenario === "contractops-lifecycle") {
      return clone(this.contractOpsLifecycleTrackers);
    }
    if (this.config.scenario === "contractops-empty") return [];
    const thresholdLedgers = this.contractOpsWarningSettings[projectId].thresholdLedgers;
    return Array.from({ length: projectId === "project-gas-owner" ? 25 : 2 }, (_, index) => ({
      trackerId: `tracker-${projectId}-${index}`,
      projectContractId: `project-contract-${projectId}-${index}`,
      contractId: index % 2 === 0 ? VALID_CONTRACT_ID : SECOND_VALID_CONTRACT_ID,
      network: "testnet" as const,
      linkEligible: index !== 2,
      warningEvaluationPending: thresholdLedgers !== null && index === 1,
      warnings:
        thresholdLedgers !== null && index === 0
          ? {
              ...(10_000 <= thresholdLedgers
                ? {
                    instance: {
                      state: "active" as const,
                      firstLowAt: OBSERVED_AT,
                      lastLowAt: OBSERVED_AT,
                      currentUntil: OBSERVED_AT + 5 * 60_000,
                    },
                  }
                : {}),
              ...(20_000 <= thresholdLedgers
                ? {
                    code: {
                      state: "active" as const,
                      firstLowAt: OBSERVED_AT,
                      lastLowAt: OBSERVED_AT,
                      currentUntil: OBSERVED_AT + 5 * 60_000,
                    },
                  }
                : {}),
            }
          : {},
      latestAttempt: { outcome: "success" as const, attemptedAt: OBSERVED_AT },
      lastGoodInstance: {
        liveUntilLedgerSeq: 1_010_000 + index,
        observedLedger: 1_000_000 + index,
        observedAt: OBSERVED_AT,
        wasmHash: INNER_HASH,
      },
      lastGoodCode: {
        liveUntilLedgerSeq: 1_020_000 + index,
        observedLedger: 1_000_000 + index,
        observedAt: OBSERVED_AT,
        wasmHash: INNER_HASH,
      },
    }));
  }

  private contractOpsReceiptsFor(projectId: GasFixtureProjectId): ContractOpsReceiptRecord[] {
    return this.contractOpsReceipts.filter((receipt) => receipt.projectId === projectId);
  }

  private rememberContractOpsPreparation(call: GasFixtureCall, result: unknown) {
    if (call.functionName !== "contract_ops/action:prepareExtension" || !isRecord(call.args))
      return;
    if (!isRecord(result) || result.status !== "prepared") return;

    const args = call.args;
    if (
      (args.projectId !== "project-gas-owner" && args.projectId !== "project-gas-member") ||
      typeof args.trackerId !== "string" ||
      typeof args.contractId !== "string"
    ) {
      return;
    }

    const prepared = result as PreparedContractOpsExtension;
    this.contractOpsPreparations.set(prepared.preparationId, {
      projectId: args.projectId,
      trackerId: args.trackerId,
      contractId: args.contractId,
      prepared,
    });
  }

  private makeContractOpsReceipt(
    context: ContractOpsPreparationContext,
    status: ContractOpsReceiptStatus,
  ): ContractOpsReceiptRecord {
    return {
      projectId: context.projectId,
      preparationId: context.prepared.preparationId,
      trackerId: context.trackerId,
      contractId: context.contractId,
      network: "testnet",
      entryKind: context.prepared.review.entryKind,
      transactionHash: context.prepared.preparedHash,
      status,
      baseline: context.prepared.review.baseline,
      intent: {
        extendTo: context.prepared.review.extendTo,
        simulationLedger: context.prepared.review.simulationLedger,
        inclusionFeeStroops: context.prepared.review.inclusionFeeStroops,
        resourceFeeStroops: context.prepared.review.resourceFeeStroops,
        totalFeeStroops: context.prepared.review.totalFeeStroops,
      },
    };
  }

  private upsertContractOpsReceipt(receipt: ContractOpsReceiptRecord) {
    this.contractOpsReceipts = [
      receipt,
      ...this.contractOpsReceipts.filter(
        (existing) => existing.preparationId !== receipt.preparationId,
      ),
    ];
    try {
      window.sessionStorage.setItem(
        CONTRACT_OPS_RECEIPTS_STORAGE_KEY,
        JSON.stringify(this.contractOpsReceipts),
      );
    } catch {
      // Browser fixture storage is best-effort and contains no signing material.
    }
    this.notify();
  }

  private removeContractOpsReceipt(preparationId: string) {
    this.contractOpsReceipts = this.contractOpsReceipts.filter(
      (receipt) => receipt.preparationId !== preparationId,
    );
    try {
      window.sessionStorage.setItem(
        CONTRACT_OPS_RECEIPTS_STORAGE_KEY,
        JSON.stringify(this.contractOpsReceipts),
      );
    } catch {
      // Browser fixture storage is best-effort and contains no signing material.
    }
    this.notify();
  }

  private applyContractOpsActionResult(call: GasFixtureCall, result: unknown) {
    if (call.functionName === "contract_ops/action:prepareExtension") {
      this.rememberContractOpsPreparation(call, result);
      return;
    }
    if (!isRecord(call.args) || !isRecord(result)) return;

    if (call.functionName === "contract_ops/action:submitExtension") {
      const preparationId = call.args.preparationId;
      if (typeof preparationId !== "string") return;
      if (
        result.status === "unauthorized" ||
        result.status === "invalid_envelope" ||
        result.status === "stale" ||
        result.status === "expired" ||
        result.status === "not_sent"
      ) {
        if (result.status === "not_sent") {
          this.updateContractOpsReceiptStatus(preparationId, result as ContractOpsSubmissionResult);
        } else {
          this.removeContractOpsReceipt(preparationId);
        }
        return;
      }
      this.updateContractOpsReceiptStatus(preparationId, result as ContractOpsSubmissionResult);
      return;
    }

    if (call.functionName === "contract_ops/action:reconcileExtension") {
      const preparationId = call.args.preparationId;
      if (typeof preparationId === "string") {
        this.updateContractOpsReceiptStatus(preparationId, result as ContractOpsSubmissionResult);
      }
    }
  }

  private updateContractOpsReceiptStatus(
    preparationId: string,
    result: ContractOpsSubmissionResult,
  ) {
    const current = this.contractOpsReceipts.find(
      (receipt) => receipt.preparationId === preparationId,
    );
    if (!current) return;
    if (!contractOpsReceiptStatuses.includes(result.status as ContractOpsReceiptStatus)) return;
    const status = result.status as ContractOpsReceiptStatus;
    const next: ContractOpsReceiptRecord = {
      ...current,
      status,
      ...(status === "confirmed" || status === "failed"
        ? { inclusionLedger: "inclusionLedger" in result ? result.inclusionLedger : undefined }
        : {}),
      ...(status === "confirmed" && "verifiedObservation" in result && result.verifiedObservation
        ? { verifiedObservation: result.verifiedObservation }
        : {}),
    };
    this.upsertContractOpsReceipt(next);
  }

  private defaultCompletion(call: GasFixtureCall): unknown {
    if (call.functionName === "wallet/signTransaction") {
      const args = call.args as { xdr: string };
      return `${args.xdr}-signed`;
    }

    if (call.functionName === "contract_ops/action:startTracking") {
      const tracker: ContractOpsFixtureTracker = {
        trackerId: "tracker-contractops-lifecycle",
        projectContractId: "project-contract-project-gas-owner-active",
        contractId: VALID_CONTRACT_ID,
        network: "testnet",
        linkEligible: true,
        warningEvaluationPending: false,
        warnings: {},
        latestAttempt: { outcome: "success", attemptedAt: Date.now() },
        lastGoodInstance: {
          liveUntilLedgerSeq: 1_000_100,
          observedLedger: 1_000_000,
          observedAt: Date.now(),
          wasmHash: INNER_HASH,
        },
        lastGoodCode: {
          liveUntilLedgerSeq: 1_020_000,
          observedLedger: 1_000_000,
          observedAt: Date.now(),
          wasmHash: INNER_HASH,
        },
      };
      this.updateLifecycleWarnings(tracker);
      this.contractOpsLifecycleTrackers = [tracker];
      this.notify();
      return { status: "tracked", trackerId: tracker.trackerId };
    }
    if (call.functionName === "contract_ops/action:refresh") {
      const tracker = this.contractOpsLifecycleTrackers[0];
      if (tracker) {
        const attemptedAt = Date.now();
        if (this.contractOpsRefreshCount < 2) {
          const observedLedger = 1_001_000 + this.contractOpsRefreshCount * 1_000;
          tracker.latestAttempt = { outcome: "success", attemptedAt };
          tracker.lastGoodInstance = {
            liveUntilLedgerSeq: observedLedger + 100,
            observedLedger,
            observedAt: attemptedAt,
            wasmHash: INNER_HASH,
          };
          tracker.lastGoodCode = {
            liveUntilLedgerSeq: 1_020_000,
            observedLedger,
            observedAt: attemptedAt,
            wasmHash: INNER_HASH,
          };
          this.updateLifecycleWarnings(tracker);
        } else {
          tracker.latestAttempt = { outcome: "unavailable", attemptedAt };
          tracker.warnings = {};
        }
        this.contractOpsRefreshCount += 1;
        this.notify();
        return { status: "refreshed", trackerId: tracker.trackerId };
      }
    }
    if (call.functionName === "contract_ops/mutation:stopTracking") {
      this.contractOpsLifecycleTrackers = [];
      this.notify();
      return null;
    }
    if (call.functionName === "contract_ops/mutation:updateWarningSettings") {
      const args = call.args as {
        projectId: GasFixtureProjectId;
        thresholdLedgers: number | null;
      };
      const current = this.contractOpsWarningSettings[args.projectId];
      if (current.thresholdLedgers !== args.thresholdLedgers) {
        this.contractOpsWarningSettings[args.projectId] = {
          thresholdLedgers: args.thresholdLedgers,
          revision: current.revision + 1,
        };
        window.localStorage.setItem(
          CONTRACT_OPS_WARNING_SETTINGS_STORAGE_KEY,
          JSON.stringify(this.contractOpsWarningSettings),
        );
        if (args.projectId === "project-gas-owner") {
          for (const tracker of this.contractOpsLifecycleTrackers) {
            tracker.warnings = {};
            tracker.warningEvaluationPending =
              args.thresholdLedgers !== null && tracker.linkEligible;
          }
        }
      }
      this.notify();
      return this.contractOpsWarningSettings[args.projectId];
    }
    if (call.functionName === "playground_projects/mutations:upsertMember") {
      const args = call.args as {
        projectId: GasFixtureProjectId;
        walletAddress: string;
        role: "editor" | "viewer";
      };
      const walletAddress = args.walletAddress.trim().toUpperCase();
      const existing = this.memberships[args.projectId].find(
        (member) => member.walletAddress === walletAddress,
      );
      const now = Date.now();
      if (existing) {
        existing.role = args.role;
        existing.updatedAt = now;
        this.notify();
        return existing._id;
      }
      const membership: FixtureMembership = {
        _id: `fixture-membership-${this.memberships[args.projectId].length + 1}`,
        walletAddress,
        role: args.role,
        createdAt: now,
        updatedAt: now,
      };
      this.memberships[args.projectId] = [membership, ...this.memberships[args.projectId]];
      this.notify();
      return membership._id;
    }
    if (call.functionName === "playground_projects/mutations:removeMember") {
      const args = call.args as {
        projectId: GasFixtureProjectId;
        membershipId: string;
      };
      this.memberships[args.projectId] = this.memberships[args.projectId].filter(
        (member) => member._id !== args.membershipId,
      );
      this.notify();
      return null;
    }
    if (call.functionName === "projects/mutation:generateApiKey") {
      const args = call.args as {
        id: GasFixtureProjectId;
        label: string;
        purpose?: "general" | "gas";
      };
      const purpose = args.purpose ?? "general";
      const prefix = purpose === "gas" ? "tg_test_" : "tk_live_";
      const token = "e".repeat(32);
      const createdAt = Date.now();
      this.apiKeys[args.id] = [
        {
          _id: `fixture-api-key-${this.apiKeys[args.id].length + 1}`,
          _creationTime: createdAt,
          label: args.label.trim() || "Default Key",
          prefix: `${prefix}${token.slice(0, 4)}...${token.slice(-4)}`,
          purpose,
          ...(purpose === "general" ? { paymentAnchor: "inhouse" as const } : {}),
          createdAt,
          requestCount: 0,
          revoked: false,
        },
        ...this.apiKeys[args.id],
      ];
      this.notify();
      return { rawKey: `${prefix}${token}` };
    }
    if (call.functionName === "projects/mutation:retire") {
      const args = call.args as { id: GasFixtureProjectId };
      this.retiredProjectIds.add(args.id);
      this.notify();
      return null;
    }
    if (call.functionName === "gas/mutations:updatePolicy") {
      const args = call.args as {
        projectId: GasFixtureProjectId;
        enabled: boolean;
        dailyCapStroops: string;
        walletHourlyLimit: number;
        allowedContractIds: string[];
      };
      const saved: StoredPolicy = {
        ...policies[args.projectId],
        enabled: args.enabled,
        dailyCapStroops: args.dailyCapStroops,
        walletHourlyLimit: args.walletHourlyLimit,
        allowedContractIds: [...args.allowedContractIds],
        updatedAt: Date.now(),
      };
      policies[args.projectId] = saved;
      this.notify();
      return clone(saved);
    }

    if (call.functionName === "gas/mutations:updateRelayerAccount") {
      const args = call.args as {
        projectId: GasFixtureProjectId;
        publicKey: string;
        status: GasRelayerSnapshot["status"];
      };
      const current = relayers[args.projectId];
      const keyChanged = current.publicKey !== args.publicKey;
      const saved: GasRelayerSnapshot = {
        ...current,
        publicKey: args.publicKey,
        status: args.status,
        balanceStroops: keyChanged ? null : current.balanceStroops,
        balanceUpdatedAt: keyChanged ? null : current.balanceUpdatedAt,
        updatedAt: Date.now(),
      };
      relayers[args.projectId] = saved;
      if (this.config.scenario === "existing-project-no-relayer") {
        this.existingProjectProvisioningState = "not_configured";
        this.existingProjectManualRelayerReady = true;
      }
      this.notify();
      return clone(saved);
    }

    if (call.functionName === "gas/mutations:setManagedRelayerStatus") {
      const args = call.args as { status: GasRelayerSnapshot["status"] };
      this.managedRelayerStatus = args.status;
      this.notify();
      return args.status;
    }

    if (call.functionName === "gas/mutations:activateManagedSponsorship") {
      this.managedPolicyEnabled = true;
      const linkedContractIds =
        this.config.scenario === "managed-no-contracts"
          ? []
          : this.config.scenario === "managed-allowlist-drift"
            ? [VALID_CONTRACT_ID, SECOND_VALID_CONTRACT_ID]
            : [VALID_CONTRACT_ID];
      this.managedPolicyAllowedContractIds = Array.from(
        new Set([...this.managedPolicyAllowedContractIds, ...linkedContractIds]),
      );
      this.notify();
      return null;
    }

    if (call.functionName === "gas/mutations:retryProvisioning") {
      if (this.config.scenario === "existing-project-no-relayer") {
        this.existingProjectProvisioningState = "pending";
        this.notify();
      }
      return "queued";
    }

    if (call.functionName === "gas/balance_action:prepareRelayerFunding") {
      return {
        status: "prepared",
        requestId: "funding-request-1",
        operation: "payment",
        amountStroops: "100000000",
        destinationPublicKey: relayers["project-gas-owner"].publicKey,
        transactionXdr: "prepared-funding-xdr",
        expiresAt: Date.now() + 300_000,
      };
    }

    if (call.functionName === "gas/balance_action:requestTestnetRelayerFunds") {
      return {
        status: "funded",
        requestId: "faucet-request-1",
        cooldownUntil: Date.now() + 86_400_000,
      };
    }

    if (call.functionName === "gas/balance_action:checkTestnetRelayerFunds") {
      return { status: "funded", requestId: "faucet-request-1" };
    }

    if (call.functionName === "gas/balance_action:prepareRelayerWithdrawal") {
      return {
        status: "prepared",
        requestId: "withdrawal-request-1",
        amountStroops: "100000000",
        relayerPublicKey: relayers["project-gas-owner"].publicKey,
        ownerWallet: OWNER_ADDRESS,
        transactionXdr: "prepared-withdrawal-consent-xdr",
        expiresAt: Date.now() + 300_000,
      };
    }

    if (call.functionName === "gas/balance_action:confirmRelayerWithdrawal") {
      this.managedRelayerStatus = "disabled";
      this.managedPolicyEnabled = false;
      this.notify();
      return { status: "verified", transactionHash: "c".repeat(64), verifiedLedger: 123 };
    }

    if (call.functionName === "gas/balance_action:refreshRelayerBalance") {
      const projectId = this.projectIdFromArgs(call.args) ?? "project-gas-owner";
      if (this.config.scenario === "balance-cooldown")
        return { status: "cooldown", retryAfterMs: 10_000 };
      if (this.config.scenario === "balance-account-not-found") {
        return { status: "account_not_found", relayer: clone(relayers[projectId]) };
      }
      if (this.config.scenario === "balance-failure") {
        return {
          status: "reader_failure",
          reason: "provider_failure",
          relayer: clone(relayers[projectId]),
        } satisfies GasRelayerRefreshResult;
      }
      relayers[projectId] = {
        ...relayers[projectId],
        balanceStroops: "43000000",
        balanceUpdatedAt: Date.now(),
        updatedAt: Date.now(),
      };
      this.notify();
      return {
        status: "success",
        relayer: clone(relayers[projectId]),
      } satisfies GasRelayerRefreshResult;
    }

    throw new Error(`Unexpected Gas E2E fixture completion: ${call.functionName}`);
  }

  private updateLifecycleWarnings(tracker: ContractOpsFixtureTracker) {
    const thresholdLedgers = this.contractOpsWarningSettings["project-gas-owner"].thresholdLedgers;
    const previousWarnings = tracker.warnings;
    tracker.warningEvaluationPending = false;
    tracker.warnings = {};
    if (thresholdLedgers === null || !tracker.linkEligible) return;

    const observedAt = tracker.latestAttempt?.attemptedAt ?? Date.now();
    if (
      tracker.lastGoodInstance &&
      tracker.latestAttempt?.outcome !== "unavailable" &&
      tracker.lastGoodInstance.liveUntilLedgerSeq - tracker.lastGoodInstance.observedLedger <=
        thresholdLedgers
    ) {
      tracker.warnings.instance = {
        state: "active",
        firstLowAt: previousWarnings.instance?.firstLowAt ?? observedAt,
        lastLowAt: observedAt,
        currentUntil: tracker.lastGoodInstance.observedAt + 5 * 60_000,
      };
    }
    if (
      tracker.lastGoodCode &&
      tracker.latestAttempt?.outcome === "success" &&
      tracker.lastGoodCode.liveUntilLedgerSeq - tracker.lastGoodCode.observedLedger <=
        thresholdLedgers
    ) {
      tracker.warnings.code = {
        state: "active",
        firstLowAt: previousWarnings.code?.firstLowAt ?? observedAt,
        lastLowAt: observedAt,
        currentUntil: tracker.lastGoodCode.observedAt + 5 * 60_000,
      };
    }
  }

  private logsFor(projectId: GasFixtureProjectId): GasLogSnapshot[] {
    return projectId === "project-gas-owner"
      ? clone(activityLogs)
      : clone(activityLogs.slice(0, 2));
  }

  private record(kind: GasFixtureCall["kind"], functionName: string, args: unknown): number {
    if (functionName === "contract_ops/action:submitExtension") {
      this.submissionAttemptCount += 1;
      try {
        window.sessionStorage.setItem(
          CONTRACT_OPS_SUBMISSION_COUNT_STORAGE_KEY,
          String(this.submissionAttemptCount),
        );
      } catch {
        // Browser fixture storage is best-effort and contains no signing material.
      }
    }
    const supported = new Set([
      "wallet/signTransaction",
      "projects/query:listByOwner",
      "users/query:getByWallet",
      "playground_projects/queries:getMyAccess",
      "playground_projects/queries:listMembers",
      "projects/query:getById",
      "contract_ops/query:getWarningSettings",
      "contract_ops/query:listByProject",
      "contract_ops/query:listExtensionReceiptsByProject",
      "contract_ops/action:startTracking",
      "contract_ops/action:refresh",
      "contract_ops/action:prepareExtension",
      "contract_ops/action:submitExtension",
      "contract_ops/action:reconcileExtension",
      "contract_ops/mutation:stopTracking",
      "contract_ops/mutation:updateWarningSettings",
      "projects/query:listApiKeys",
      "project_contracts/query:listByProject",
      "contract_events/query:listByProject",
      "webhook_endpoints/query:getSummary",
      "payment_intents/queries:getProjectStats",
      "payment_intents/queries:getPaymentIntent",
      "transactions/mutation:reportSubmitted",
      "gas/queries:getPolicy",
      "gas/queries:getRelayerAccount",
      "gas/queries:getProvisioningStatus",
      "gas/queries:getManagedActivationReview",
      "gas/queries:getFundingStatus",
      "gas/queries:getFaucetStatus",
      "gas/queries:getWithdrawalStatus",
      "gas/queries:getRelayerFundsForOwner",
      "gas/queries:getTelemetry",
      "gas/queries:listLogsPage",
      "gas/queries:getExecutionDetail",
      "gas/mutations:updatePolicy",
      "gas/mutations:updateRelayerAccount",
      "gas/balance_action:refreshRelayerBalance",
      "gas/mutations:retryProvisioning",
      "gas/mutations:setManagedRelayerStatus",
      "gas/mutations:activateManagedSponsorship",
      "gas/balance_action:prepareRelayerFunding",
      "gas/balance_action:submitRelayerFunding",
      "gas/balance_action:requestTestnetRelayerFunds",
      "gas/balance_action:checkTestnetRelayerFunds",
      "gas/balance_action:prepareRelayerWithdrawal",
      "gas/balance_action:confirmRelayerWithdrawal",
      "gas/balance_action:continueRelayerWithdrawal",
      "gas/balance_action:cancelRelayerWithdrawal",
      "projects/mutation:generateApiKey",
      "projects/mutation:retire",
      "playground_projects/mutations:upsertMember",
      "playground_projects/mutations:removeMember",
    ]);
    if (!supported.has(functionName)) {
      throw new Error(`Unexpected Gas E2E fixture call: ${functionName}`);
    }
    const id = ++this.callId;
    this.calls.push({
      id,
      kind,
      functionName,
      args: clone(args),
      status: kind === "query" ? "fulfilled" : "pending",
    });
    return id;
  }

  private updateCall(id: number, status: GasFixtureCall["status"]) {
    const call = [...this.calls, ...this.retiredCalls.values()].find(
      (candidate) => candidate.id === id,
    );
    if (call) call.status = status;
  }

  private queryKey(functionName: string, args: unknown): string {
    return `${functionName}:${JSON.stringify(args)}`;
  }

  private projectIdFromArgs(args: unknown): GasFixtureProjectId | null {
    if (!args || typeof args !== "object") return null;
    const value =
      (args as { projectId?: unknown; id?: unknown }).projectId ??
      (args as { projectId?: unknown; id?: unknown }).id;
    return value === "project-gas-owner" || value === "project-gas-member" ? value : null;
  }

  private stringFromArgs(args: unknown, key: string): string | null {
    if (!args || typeof args !== "object") return null;
    const value = (args as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  }

  private telemetryDayFromArgs(args: unknown): string {
    return this.stringFromArgs(args, "utcDayKey") ?? "2026-09-16";
  }

  private ownerProjectsFor(session: GasFixtureSession): GasFixtureProjectId[] {
    return sessions[session].ownerProjects.filter((id) => !this.retiredProjectIds.has(id));
  }

  private projectForSettingsFixture(
    id: GasFixtureProjectId,
    session: GasFixtureSession,
  ): FixtureProject & { isOwner?: boolean } {
    const project = clone(projects[id]);
    if (session.startsWith("settings-")) {
      project.name = "Owner Gas Project";
      project.description = "Project settings fixture description.";
      if (id === "project-gas-member") project.ownerAddress = VIEWER_ADDRESS;
    }
    return project;
  }

  private notify() {
    this.revision += 1;
    this.listeners.forEach((listener) => listener());
  }
}

let singleton: GasFixtureStore | null = null;

export function getGasFixtureStore(): GasFixtureStore {
  singleton ??= new GasFixtureStore();
  return singleton;
}

export type GasFixtureBrowserApi = {
  configure: (config: Partial<GasFixtureConfig> & Pick<GasFixtureConfig, "session">) => void;
  setScenario: (scenario: GasFixtureScenario) => void;
  setConnection: (connected: boolean) => void;
  simulateReactiveUpdate: () => void;
  simulateStoredPolicyUpdate: () => void;
  simulateProvisioningCommit: () => void;
  resolveNext: (functionName?: string, value?: unknown) => void;
  rejectNext: (functionName?: string, message?: string) => void;
  rejectSigning: (
    code: "WALLET_REJECTED" | "WALLET_STALE_SESSION" | "WALLET_NOT_CONNECTED",
  ) => void;
  deferNextSigning: () => void;
  getCalls: () => GasFixtureCall[];
  getSignTransactionCount: () => number;
  getSubmissionAttemptCount: () => number;
  getConfig: () => GasFixtureConfig;
};

declare global {
  interface Window {
    __veloGasE2E?: GasFixtureBrowserApi;
  }
}

export function installGasFixtureBrowserApi(store: GasFixtureStore) {
  if (typeof window === "undefined") return;
  window.__veloGasE2E ??= {
    configure: (config) => store.configure(config),
    setScenario: (scenario) => store.setScenario(scenario),
    setConnection: (connected) => store.setConnection(connected),
    simulateReactiveUpdate: () => store.simulateReactiveUpdate(),
    simulateStoredPolicyUpdate: () => store.simulateStoredPolicyUpdate(),
    simulateProvisioningCommit: () => store.simulateProvisioningCommit(),
    resolveNext: (functionName, value) => store.resolveNext(functionName, value),
    rejectNext: (functionName, message) => store.rejectNext(functionName, message),
    rejectSigning: (code) =>
      store.rejectNext("wallet/signTransaction", "Wallet request rejected.", code),
    deferNextSigning: () => store.deferNextSigning(),
    getCalls: () => store.getCalls(),
    getSignTransactionCount: () => store.getSignTransactionCount(),
    getSubmissionAttemptCount: () => store.getSubmissionAttemptCount(),
    getConfig: () => store.getConfig(),
  };
}
