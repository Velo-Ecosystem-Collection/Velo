---
type: module
area: projects
status: current
last_updated: 2026-12-22
source_of_truth: repository
---

# Projects and Verification

## Purpose

Connects a wallet-owned Velo project in Convex to a Soroban Registry project and a list of official contract IDs, with a public safe verification view.

## Current Status

Implemented in the Testnet alpha codebase; live deployment state must be checked against [[contracts/Contracts Overview]].

ContractOps has project-scoped tracker storage, an authorized cursor-paginated project read, authenticated start/refresh actions, and an authenticated dashboard route at `/projects/[projectId]/contractops`, linked from the selected project's Observe navigation. Owners, editors, and viewers can inspect independent instance and WASM code TTL readings, including live-until ledger, observed ledger, remaining ledgers at the read, and last successful read time. Readings become stale after five minutes. Owners and editors can select an active Registry link to start tracking, refresh a tracked contract, and untrack it after confirmation. The selector excludes pending or inactive links, and untracking removes saved observations while preserving the official Registry link. Viewers retain read-only access. Operation feedback includes shared cooldown timing, and refresh completion is reported separately from whether the new TTL values are available. Partial and failed refreshes retain the last good value per entry and label it as historical; an unavailable latest attempt has a separate status. The shared pure classifier in `contract_ops/observations.ts` applies inclusive remaining-ledger thresholds to each independently verified entry, uses the five-minute freshness boundary, and preserves unknown and unsupported outcomes. Fenced initial tracking and refresh completion now persist one warning slot per instance and code entry in the same tracker transaction as accepted observations. Repeated low readings update one slot, healthy readings resolve it, and unavailable or stale readings suspend it while retaining warning timestamps. Each slot records the policy revision used to evaluate it, so a settings change does not make an old warning current. The viewer-authorized tracker projection exposes only active warning slots whose evaluation matches the current policy revision and whose Registry link is still active for the tracked project and contract. It includes an exclusive five-minute visibility deadline so the client clock can age out the warning without another query. Policy changes mark eligible trackers as awaiting evaluation. Suppressed warnings leave last-good TTL readings and their original observation timestamps visible; lease and retry metadata remain private. The ContractOps page includes an accessible threshold form for owners and editors and read-only threshold text for viewers. It saves or clears the project setting from 0 through 1,000,000 whole ledgers and reports validation, pending, and sanitized failure feedback. Each qualifying instance or WASM code entry displays one low-TTL warning until its exclusive freshness deadline. The page clock changes the entry to stale without another tracker query, while retaining its last-known ledger and observation time. Eligible trackers awaiting a new policy evaluation show a pending status. Inactive Registry links suppress current warnings and mark retained readings historical. The settings query and mutation retain their viewer-read and editor-write authorization. Unchanged saves preserve the revision, while actual changes increment it once. New trackers carry an indexed `nextCheckAt` timestamp two minutes after creation or initial observation completion. The private `enrollLegacyTrackers` mutation assigns that delay to at most 25 previously unscheduled trackers per call and makes progress across repeated calls, including rows for retired projects or unavailable/inactive links. It updates only `nextCheckAt`, preserving refresh completion fences and observations. Older tracker rows remain readable until enrolled. Hosted Testnet qualification remains follow-on work. Repeated starts return the existing row without another RPC read. A confirmed WASM instance can be tracked with unavailable TTL readings, while unsupported or unconfirmed instances are not newly tracked. The shared reader verifies Testnet identity and paired instance/code entries. A project-wide 30-second cooldown limits reads. Completion rechecks current editor access, link status/revision, and row identity, preventing late refreshes after untracking, link changes, or membership revocation. Failed refreshes update attempt status while preserving last-good readings. Public untracking remains scoped to project and tracker ID, is retry-safe, and preserves the official Registry link.

`packages/backend/convex/tests/contract_ops/` covers these role and project boundaries with `convex-test`. Rejection fixtures for inactive links and malformed contract IDs must belong to the caller's active project so the intended status or address validation is reached before the foreign-link guard.

Manual and scheduled refreshes share an optional per-tracker lease. Manual claims recheck editor access and consume the existing project cooldown before dispatch. A one-minute Convex cron invokes the private worker, which selects at most 12 due trackers in timestamp order and runs at most three Testnet reads concurrently. Each claim rechecks project retirement and active Registry-link identity before RPC. Ineligible rows advance by two minutes without a read. Completion checks the lease token and expiry and current link revision before merging observations independently by monotonic ledger. Code observations inconsistent with an equal-or-newer instance WASM hash are discarded. Accepted scheduled results advance by two minutes. Unavailable results retry after two, four, then at most five minutes, while successful or partial reads reset the delay. Worker results contain aggregate counts only. One sanitized structured run summary records UTC start time, duration, status, and aggregate counts. Hosted schedule verification remains pending.

## Primary Locations

- `packages/backend/convex/projects/`
- `packages/backend/convex/project_contracts/`
- `contracts/registry/`
- `packages/stellar/src/registry.ts`
- `apps/web/features/projects/`
- `apps/web/app/projects/`, `apps/web/app/verify/[slug]/page.tsx`

## Responsibilities and Entry Points

- `projects/mutation.ts`: create/update drafts, registration state, settings, logos, and owner-scoped changes. Project Settings restricts selected logo files to image types up to 2 MB in the browser; the wallet selector can use that same current project logo.
- `projects/query.ts`: owner/member project lists, dashboard summaries, project reads, public verification, and API-key-backed reads.
- `playground_projects/schema.ts`, `mutations.ts`, `queries.ts`: project membership records and role-checked member management.
- `apps/web/features/projects/project-members.tsx`: owner-only Project Settings controls for membership.
- `api_keys/schema.ts` and `projects/mutation.ts` / `query.ts`: owner-generated, one-time API credentials. New keys can be general or Gas-only Testnet; only key hashes are persisted, and the private list query returns a safe projection without the hash.
- `project_contracts/mutation.ts` and `query.ts`: pending/active/stale/error lifecycle for official contract links.
- `packages/backend/convex/contract_ops/schema.ts`: project-scoped ContractOps tracker rows, independent last-good instance/code observations, and revisioned per-entry warning lifecycle slots.
- `packages/backend/convex/contract_ops/mutation.ts`: bounded, private legacy tracker enrollment through the `by_next_check_at` index, plus settings and authenticated tracking mutations.
- `packages/backend/convex/contract_ops/query.ts`: viewer-authorized warning settings and bounded tracker pages with explicit public projections.
- `packages/backend/convex/contract_ops/mutation.ts`: private, editor-authorized start tracking for active project links, with idempotent retries and previous-link protection; public editor-authorized stop tracking scoped to the project and tracker row.
- `packages/backend/convex/contract_ops/action.ts` and `action_internal.ts`: public start/refresh actions with trusted Testnet RPC reads, project cooldown claims, and fenced persistence after rechecking role and target identity.
- `VeloRegistry`: authoritative on-chain project identity and contract references.

## Data Model

Convex `projects` stores metadata, owner identity, slug, Registry ID/transaction/status, payment-access cache, default payment anchor, optional normalized name, and optional retirement timestamp/actor. `projectMemberships` stores a project-scoped wallet or contract-account address, role, adding actor, and timestamps. The schema retains its legacy `owner` role value, but actual owner authority is derived from the project; an owner-role membership row cannot grant ownership. Identity addresses are normalized and StrKey-checksum-validated on write; `G...` and `C...` are supported where an account identity is appropriate. Transaction-source and classic-wallet boundaries still require `G...`. Adding an existing address updates its role, and the project owner cannot be changed or removed through membership controls. Retirement is separate from Registry status and retains the project record, logo, history, and on-chain Registry/PayAccess state. `projectContracts` stores each contract link and sync state. Organizations and memberships provide broader identity/role context.

Membership is off-chain and grants access immediately; it does not delegate Soroban Registry ownership or wallet signing authority. Owners manage members and retain existing owner-only operations, including API keys, retirement, Gas funds/relayer controls, and on-chain owner operations. Editors can perform the existing ordinary work, including Playground, Gas policy, and webhook endpoint changes. Viewers can inspect authorized project information. Convex role checks enforce these boundaries; removed members lose access on the next read/write. Retired projects reject normal member access. A passkey smart account can own a project and authorize Registry registration, contract links, and payment activation. Classic-source-only operations remain unavailable to that identity; connecting a separate G address does not transfer project ownership or grant it owner authority.

Project IDs remain canonical route and authorization targets. Active project names are unique per owner token identity after trimming outer whitespace and lowercasing; different owners may reuse a name. Legacy ownership is checked by wallet address, and duplicate legacy names remain unchanged while preventing further conflicting names. `backfillProjectNormalizedNames` is part of the existing migration runner; owner/name index reads are used once that owner scope is backfilled, with owner scans preserving the rule during migration.

Creation treats the supplied slug as a preferred base. Slugs are globally unique and remain reserved after retirement; a collision gets a server suffix, and the server builds metadata JSON/hash from the final slug. Settings show the project ID and slug, and the sidebar switcher includes slugs so same-named projects remain distinguishable.

Project Settings offers owner-only retirement with exact, case-sensitive confirmation of the persisted name. Retired projects disappear from owner/member lists, dashboards, verification, public events, wallet publications, and public Playground shares. New project work is blocked, while already created checkout sessions, admitted Gas requests, provider work, and webhook retries retain their completion paths. There is no restore or purge path in this feature.

The project switcher includes active shared projects and labels each with its role. Project Settings shows membership controls only to the owner; non-owners see read-only settings.

The owner-only Project Settings form uploads or removes the project logo. The published Wallets config can select that asset for its public selector; the public wallet-config query resolves the current logo URL from `logoStorageId` when the selector is loaded.

## Important Flow

Draft → a classic wallet signs a direct `register_project` call or a passkey smart account executes the expected Registry call → Convex stores pending hash → confirmation verifies the exact direct call or smart-account `execute` target and arguments → sync stores Registry project ID → owner can add official contracts → public `/verify/[slug]` returns active only when local/Registry state is consistent. If a project reaches `registered` without its Registry ID, payment activation retries confirmation from the saved registration transaction before submitting; re-sync is idempotent and does not replay registration webhooks. Payment activation follows the same owner-authorized direct-call or smart-account route.

## Common Change Locations

- Project fields or status: `packages/backend/convex/projects/schema.ts`, `mutation.ts`, `query.ts`.
- On-chain registration/link transactions: `packages/stellar/src/registry.ts` and `apps/web/features/projects/dashboard.tsx` / `project-contracts.tsx`.
- Public verification shape: `projects/query.ts` and `apps/web/features/projects/public-verification.tsx`.
- Project console UI/navigation: `apps/web/app/projects/` and `apps/web/core/app-shell.tsx`.
- Settings retirement UI and selection cleanup: `apps/web/features/projects/project-settings.tsx`, `apps/web/core/app-shell.tsx`, and `packages/ui/src/components/ui-customs/sidebar/`.
- Retirement and name allocation rules: `projects/mutation.ts`, `projects/query.ts`, `projects/helpers.ts`, and `projects/schema.ts`.

## Risks / Gotchas

- Owner authorization is wallet identity/token based; do not add unauthenticated project mutations.
- New Gas API keys are Testnet-only and server-side. They authorize Gas Station routes only; general keys authorize checkout/project APIs only. Legacy purpose-less keys retain prior behavior during migration.
- Registry and Convex can temporarily disagree while a transaction is pending or stale.
- `registryProjectId` is currently indexed without a Registry contract namespace. Registration sync rejects IDs already assigned to another Convex project; if historical records contain duplicates, PayAccess event mirroring fails closed and keeps its cursor at the unresolved event until the rows are deliberately reconciled.
- Retirement is a Convex lifecycle flag; it does not change Registry status or erase financial/on-chain records. Completion workers must keep their existing identity, expiry, and accounting checks.
- Metadata hashes and contract IDs are validated; public verification intentionally returns no official contracts when a mismatch is detected.

## Related Notes

[[contracts/VeloRegistry]], [[data/Convex Schema]], [[modules/Wallet Authentication]], [[stellar/Transaction Lifecycle]]
