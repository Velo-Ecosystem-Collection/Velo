# ContractOps Testnet operator and reviewer guide

This guide covers live inspection and owner/editor authorized TTL extension for supported Soroban contract-instance and WASM-code entries in Velo ContractOps. The extension path uses Stellar Testnet and the member’s connected classic wallet.

## Before you start

- Have a Velo project with an **active** official Registry link for the contract. An owner can add a link from the project’s **Contracts** page.
- Sign in to that project with an owner or editor account to start tracking, refresh, and untrack. A viewer can inspect readings without changing tracking.
- Confirm the public contract ID is a Stellar contract address on Testnet.

ContractOps reads the linked contract’s instance entry, discovers its WASM hash, then reads the instance and matching WASM code entries together. For an extension, it prepares one supported entry, shows the simulated fee and baseline, asks the member to sign in their wallet, and waits for a separate **Submit to Testnet** click. The server checks project access, the saved target and live TTL, the prepared transaction hash, and the current account sequence before it claims the preparation. After Testnet preflight it repeats authorization and link checks, rereads the selected target and account sequence, then submits the transaction once. The server never holds the member’s signing key.

## Submit an authorized extension

1. Open **Observe → ContractOps** in the project and choose a tracked instance or WASM code entry with a current reading. Owners and editors can submit, while viewers remain read-only.
2. Review the Testnet source wallet, selected entry, live-until and remaining TTL, requested lifetime, simulation ledger, fees, and review expiry.
3. Select **Sign with wallet** and approve the transaction in the connected classic Testnet wallet.
4. Review the dialog again, then select **Submit to Testnet** to authorize the one-time network submission.
5. Save the displayed transaction hash. A pending or unknown outcome remains associated with that hash and cannot be submitted again from the same preparation. A pending or duplicate send gets one immediate receipt lookup. To resume an unresolved result, call `contract_ops/action:reconcileExtension` with the project ID and preparation ID while signed in with the original wallet and current owner/editor access.

If the selected entry’s live-until value or WASM executable changes, or the account sequence advances before submission, ContractOps requires a new review. A timeout triggers one bounded lookup by the saved hash. `NOT_FOUND`, malformed responses, and RPC failures stay unresolved and do not prove the send failed. Receipt recovery remains available after the preparation expires or its tracker or Registry link changes, and it never resends the transaction. After confirmation, the server rereads the exact selected entry and saves verification only when the observation is at or after the inclusion ledger and its live-until value exceeds the saved baseline. An unavailable, earlier, unchanged, or mismatched read keeps the confirmed receipt intact. Call `contract_ops/action:reconcileExtension` again to retry incomplete verification without another transaction lookup or submission. If evidence was saved while a checker lease was active, reconciliation can project that saved reading after the lease ends, provided the tracker and Registry link still match. The member-authorized `contract_ops/query:listExtensionReceiptsByProject` query pages claimed receipts across the project, including after expiry or tracker removal. It returns target identity, hash, saved status, fee intent, inclusion ledger, baseline and verified TTL evidence. The ContractOps dashboard now displays this history, a Testnet explorer link and paired TTL readings. Classic-wallet owners and editors can check unresolved status or retry post-confirmation TTL verification; the action requires the original signing wallet and does not resubmit. This local implementation has deterministic tests; hosted submission and reviewer evidence remain pending.

## Check TTL from a terminal

From the repository root, read a contract directly from public Stellar Testnet RPC:

```sh
pnpm --filter @repo/stellar smoke:contractops <CONTRACT_ID>
```

The command accepts one checksum-valid contract ID. A successful paired read prints a JSON report with the Testnet network, contract ID, entry keys, `liveUntilLedgerSeq`, observed ledger, remaining ledgers, and UTC observation time for each available entry. It exits with code `0` when both entries are available. Partial or unavailable readings exit `1`, and invalid input exits `2`. The report contains public chain observations and excludes credentials.

Compare each returned entry with the corresponding **Contract instance** or **WASM code** reading in the hosted project. Ledger advances between calls, so record each sample’s observed ledger and timestamp along with its TTL.

## Track and inspect a project contract

1. Open the project’s **Observe → ContractOps** page.
2. As an owner or editor, choose the contract under **Active Registry link**, then select **Track contract**. A successful Testnet read starts tracking. If the contract is a confirmed WASM instance but its TTL cannot be read, it can still appear with unknown readings.
3. Select **Refresh** on a tracked contract to request a new reading. A shared 30-second project cooldown applies to tracking and refreshes.
4. Inspect **Contract instance** and **WASM code** independently. Each reading identifies its status, live-until ledger, observed ledger, remaining ledgers at read time, and last successful read in UTC.
5. To stop tracking, select **Untrack** and confirm. This removes the saved ContractOps row and its readings. The official Registry link remains active on the project’s **Contracts** page, so it can be tracked again.

| Status | Meaning |
| --- | --- |
| **Live at last read** | The latest successful read returned a usable TTL for this entry. The value reflects the observed ledger and timestamp on screen. |
| **Stale** | The last successful observation has aged beyond ContractOps’ five-minute freshness window. Refresh to request a current reading. |
| **Unknown** | ContractOps could not confirm a usable TTL in the latest attempt. Any retained value is historical and is shown separately from a confirmed current reading. |
| **Unsupported** | The confirmed contract executable is not a supported WASM contract. |

Remaining ledgers at read time equals `liveUntilLedgerSeq − observedLedger`. Zero remaining ledgers is valid when the entry remains live through the observed ledger. A `liveUntilLedgerSeq` value of zero is invalid for the current ledger and is reported as **Unknown**. A partial result can provide one entry while the other remains **Unknown**. A failed read preserves the last successful value and reports the latest attempt separately; a retained value is historical, not evidence that the entry is currently live or archived.

Owners and editors can set a threshold from 0 through 1,000,000 whole ledgers, inclusive, or clear it. A warning qualifies when a fresh, verified entry has remaining TTL at or below the saved threshold. Instance and WASM code are evaluated independently. An unset or cleared threshold disables warnings while scheduled reads continue. An unchanged save leaves the policy revision unchanged; a changed value advances it once. After a threshold change, previous-revision warnings stay hidden until the next accepted observation evaluates the new policy. The dashboard shows **Threshold evaluation pending** during that interval. A fresh healthy reading resolves that entry’s warning slot; an unavailable, stale, or unverified latest entry reading suspends it. Repeated low readings reuse the same per-entry slot, so they do not create more warning records. The client hides an active warning at its exclusive five-minute deadline even if no new query arrives.

## Scheduled checker behavior

Convex runs the private Testnet checker once per minute. Each invocation first enrolls at most 25 legacy tracker rows that do not yet have a due time, then selects at most 12 due trackers and performs at most three reads concurrently. A newly tracked or accepted tracker observation is normally due again in two minutes. If a read is unavailable, the worker retries after two minutes, then four minutes, then at most five minutes; a complete or partial accepted read resets that retry sequence. Retired projects and trackers whose official Registry link is missing, inactive, or no longer matches are deferred without an RPC call.

The worker emits one aggregate `contract_ops_scheduled_check` log per invocation. It contains `startedAtUtc`, `durationMs`, `status`, and the selected, completed, partial/unavailable, skipped, and failed counts. It does not include contract IDs, RPC URLs, credentials, or raw provider errors. A one-minute cron interval is not a promise that every tracker receives a read each minute: the nominal per-tracker interval is two minutes, and due work is bounded by the batch and concurrency limits.

Manual tracking and refresh share a 30-second project cooldown. Do not use **Refresh** when collecting consecutive scheduled samples; it changes the observation and makes the schedule evidence ambiguous.

## Troubleshooting

| What you see | What it means and what to check |
| --- | --- |
| **No Low TTL warning** | Confirm the threshold is saved, the Registry link is active, and the entry’s latest successful observation is fresh. The warning appears only when that entry’s remaining ledgers are at or below the threshold. Instance and WASM code may differ. |
| **Threshold evaluation pending** | The project setting changed after the last check. Wait for the next accepted scheduled read; the previous policy’s warning is intentionally hidden. |
| **Unknown** or **Latest TTL read unavailable** | The latest attempt did not confirm a usable TTL for that entry. Check the attempt time and status, keep the last-good value labeled historical, and allow the scheduled retry. A zero or missing live-until value is not a usable TTL. |
| **Stale** | The verified observation is at least five minutes old. Check for recent checker log events and nonzero failure, skipped, or partial/unavailable counts. A hosted schedule or deployment that has not been verified can also leave observations stale. |
| **Registry link unavailable** | Current warnings are suppressed until the project has the same active official link again. The saved readings remain historical. |
| **Unsupported** | The reader confirmed an executable outside the supported WASM contract path. ContractOps does not track it as a supported contract instance. |
| **Manual refresh is delayed** | The project-wide 30-second read cooldown or an in-flight refresh lease is active. Use the displayed retry time before trying again. |

## Reviewer procedure

Use a dedicated Testnet qualification project and a contract with enough live TTL for two scheduled observations. Do not induce an outage on a shared deployment or public Testnet RPC.

1. Record the candidate source SHA and the deployed web and Convex revisions. Confirm that the web app targets that Convex deployment and that the project has owner/editor and viewer accounts.
2. Run the read-only smoke command. Keep the contract ID, paired instance/code keys, live-until values, observed ledger, remaining ledgers, and UTC time. Reject the fixture if either entry has no usable TTL or cannot remain live through the capture window.
3. Confirm the contract has an active official Registry link in the project’s **Contracts** page. As an owner or editor, open **Observe → ContractOps**, track that link, and leave the tracker in place for review.
4. First save a threshold below both current readings. Then choose a qualifying threshold with enough margin for the next two-minute check. To demonstrate one warning, choose a whole-ledger threshold at or above the lower remaining-TTL reading and below the other entry’s reading, with enough separation to remain so through both samples. If both entries qualify, capture one warning in each labeled entry region.
5. Capture the saved threshold and the first low observation. Wait for two consecutive scheduled checks without using **Refresh**. Capture each card’s entry label, warning count, observed ledger, live-until ledger, remaining ledgers, and UTC observation time. Use scoped query/test output to confirm the same warning slot’s first-low timestamp across both checks; the screenshot alone shows warning cardinality, not its stored slot identity. Capture the matching aggregate checker log lines.
6. Clear the threshold and capture that warnings are disabled. Sign in as a viewer and capture the read-only setting and warning state. Use scoped automated test output for foreign-project denial; do not put another project’s private data in screenshots or logs.
7. For unavailable, stale, and recovery cases, use the deterministic ContractOps tests or an isolated qualification deployment. Label test-harness evidence separately from live Testnet evidence. Show historical values with their original timestamps and ledgers, and do not claim that an unavailable read proves health, expiration, or archival.
8. Attach the sanitized screenshots, checker logs, focused test output, final source SHA, web and Convex deployment revisions, agreed base SHA, and all 18 sub-sprint commit SHAs to the public D2 PR. Include the hosted route and reviewer instructions through project membership. Never include passwords, session tokens, secret keys, private RPC URLs, or environment values.

## D2 qualification record

Keep these evidence items with the public D2 PR. Update the rows only after verifying the corresponding run or artifact; a local simulated browser result is not hosted Testnet evidence.

| Evidence | Record |
| --- | --- |
| Hosted route and access | Pending hosted owner/editor and viewer access instructions. Share access through project membership; do not store credentials here. |
| Scheduled checks | Pending two consecutive hosted runs with UTC times, per-entry ledgers/TTLs, screenshots, and sanitized aggregate logs. |
| Warning lifecycle | Pending hosted threshold, deduplicated warning, clear, and recovery evidence. Deterministic test evidence must be labeled separately. |
| Automated tests | **Verified locally on 2026-12-22:** `cd packages/backend && ./node_modules/.bin/vitest run convex/tests/contract_ops` passed 7 files and 66 tests; `cd apps/web && ./node_modules/.bin/playwright test --config=playwright.contractops.config.ts` passed 14 Chromium browser tests with simulated fixtures. Attach the full output and the D2 PR’s CI run link when the PR exists. |
| Source and deployment | Record the D2 base SHA, final source SHA, deployed web and Convex revisions, and the 18 D2 commit SHAs in the public PR. |

Representative backend case names passed: `legacy enrollment advances through bounded batches and ignores scheduled trackers`; `owners and editors save, clear, and revise warning thresholds`; `warning threshold writes reject invalid values and unauthorized projects`; `initial and repeated low readings persist one warning slot per entry`; `scheduled worker applies bounded unavailable backoff and resets after recovery`; and `scheduled outage recovery preserves warning identity and ages delayed readings`. Browser cases passed for viewer read-only access, threshold validation/save/clear, rejected-save retry, warning evaluation pending, inactive links, and stale transition without another read. The browser suite uses simulated fixtures and is not a live Testnet or hosted-scheduler demonstration.

As of 2026-12-22, the local branch `instawards/contractops-ttl/week-2` has 17 D2 commits ahead of its tracked origin branch, with this operator-guide change as the latest commit. Its parent implementation revision is `8b5ccbcef925f6ffcbb5491be77077284b92d2f6`. GitHub returned no pull request for the branch and no push-triggered Actions run for its latest head. Hosted scheduled reads, reviewer access, screenshots, checker logs, deployment revisions, and PR-linked test output are therefore **pending**. The focused local test results above do not close any hosted or merge gate.

## D1 Testnet preflight record

The checked-in fixture manifest lists five public Testnet fixtures. The smoke command returned `outcome: unavailable` with no usable TTL entries for each fixture during these checks against source revision `52c20986b45ab64b6944866ed06e6e53e7c6a0e4`:

| Fixture | Contract ID | Smoke check (UTC) | Result |
| --- | --- | --- | --- |
| `hello` | `CCTVBDL3OUNZXS2F6KUNPG4RGCKMI3F57SQ7YHFLG6TIK4NKDEDKMAG3` | 2026-12-19 02:54:24.968 | Unavailable, no entries |
| `numeric` | `CBYINBKV52V5J7FQGLFQHFPNWKGW3ACXASGEKWCFNCMLEESOKBACZ5NY` | 2026-12-19 02:54:25.831 | Unavailable, no entries |
| `collections` | `CBTYOCIVGJ2QGREMT6OXVBSGWGJASPNEXJORM34IPS2PBBRLQLXZNTHY` | 2026-12-19 02:54:26.600 | Unavailable, no entries |
| `custom-types` | `CDE5XAK4N5JCGWNPGCXPEWV4VWBAPT2J7RTHLPNUFD6N5PURJCDYVLYK` | 2026-12-19 02:54:27.480 | Unavailable, no entries |
| `auth-events-errors` | `CDT3DBQMKRMWDOOXODNYD6ZP27LEZS5JMN2FMSL5OYXVDJJVI34U2TSQ` | 2026-12-19 02:54:28.249 | Unavailable, no entries |

A direct paired RPC sample for the manifest’s `hello` contract at **2026-12-19 02:57:37.693 UTC** confirmed both entries at ledger **6,325,080**:

| Entry | Returned key | `liveUntilLedgerSeq` | Last modified ledger |
| --- | --- | ---: | ---: |
| Instance | `AAAABgAAAAGnUI17dRuby0XyqNebkTCUxGy9/KH8HKs3poVxqhkGpgAAABQAAAAB` | `0` | 3,754,794 |
| WASM code | `AAAABwyFyfh13sOQxBaPI4hp5use9+fwBBr3OS3gN+4is3wO` | `0` | 3,754,788 |

The TTL reader reported `outcome: unavailable` and `verifiedWasmInstance: true`. The fixture is confirmed as WASM, but neither entry supplies a usable TTL. These readings do not qualify a hosted dashboard demo. Run the smoke command again with a live replacement if these fixtures have expired or Testnet has reset.

## D1 verification run — 2026-12-19

The following focused local suites passed on the D1 branch:

| Area | Command (run from the listed package directory) | Result |
| --- | --- | --- |
| Convex backend | `cd packages/backend && ./node_modules/.bin/vitest run convex/tests/contract_ops` | 4 files, 25 tests passed |
| Stellar reader and smoke utility | `cd packages/stellar && node --experimental-strip-types --test src/contract-ops-*.test.ts` | 29 tests passed |
| Web status and navigation | `cd apps/web && node --experimental-strip-types --test features/projects/contract-ops-observations.test.ts features/projects/sidebar-navigation.test.ts` | 8 tests passed |
| ContractOps browser flow | `cd apps/web && ./node_modules/.bin/playwright test --config=playwright.contractops.config.ts` | 11 tests passed |

**Total: 73 tests passed, 0 failed.** The browser suite starts a local Next.js server and uses the repository's simulated ContractOps fixtures (`VELO_CONTRACTOPS_E2E_FIXTURES=1`). It verifies the project route and interaction flow; it is not a live Testnet dashboard demonstration.

The read-only smoke reader was also run against the five manifest fixtures above and three additional public contract IDs on 2026-12-19. All eight returned `outcome: unavailable` with an empty `entries` object:

| Contract ID | Result |
| --- | --- |
| `CCTVBDL3OUNZXS2F6KUNPG4RGCKMI3F57SQ7YHFLG6TIK4NKDEDKMAG3` | Unavailable; no usable entries |
| `CBYINBKV52V5J7FQGLFQHFPNWKGW3ACXASGEKWCFNCMLEESOKBACZ5NY` | Unavailable; no usable entries |
| `CBTYOCIVGJ2QGREMT6OXVBSGWGJASPNEXJORM34IPS2PBBRLQLXZNTHY` | Unavailable; no usable entries |
| `CDE5XAK4N5JCGWNPGCXPEWV4VWBAPT2J7RTHLPNUFD6N5PURJCDYVLYK` | Unavailable; no usable entries |
| `CDT3DBQMKRMWDOOXODNYD6ZP27LEZS5JMN2FMSL5OYXVDJJVI34U2TSQ` | Unavailable; no usable entries |
| `CCFQFAVBDLBR2XH74LYG7DPTRHE4IIUDCYFTSOSM2T6HSHP5KSM7HYLH` | Unavailable; no usable entries |
| `CDVSGPL3HFBGJ6ZEYQUAVE3OH3XE2ZE5ZT2GWPA3LKOYVD4UBPQJ2VHB` | Unavailable; no usable entries |
| `CAZDIM6GMNYMY7FRY3LOZQ5IOXM3QE55GHMHNOYKNXI52ATE5JZ3QSZL` | Unavailable; no usable entries |

**Acceptance result:** the local automated-test criterion is demonstrated, and a live CLI smoke sample is now available below. The candidate has not yet been tracked from an active Velo Registry link or shown in a hosted ContractOps dashboard. Hosted reviewer access and matching deployment evidence are also outstanding, so D1 remains pending overall.

The user-provided contract `CC33ZSM7OC3ZGIGWQ7ZRSTEI5XNQJXR42Q67SZ5UAIXPPG5O3TAE4NRY` was checked separately on 2026-12-19. The smoke command returned `exitCode: 1`, `outcome: unavailable`, and no usable entries. A direct reader call returned `ok: true`, `verifiedWasmInstance: true`, but no instance or code TTL observations. A raw read confirmed the WASM instance and linked code entry while both TTLs were zero at observed ledger `6,327,932`; both were last modified at ledger `4,808,309`.

| Entry | Ledger key | `liveUntilLedgerSeq` | Last modified ledger |
| --- | --- | ---: | ---: |
| Instance | `AAAABgAAAAG3vMmfcLeTINaH8xlMiO3bBN481D35Z7QCLvebrtzATgAAABQAAAAB` | `0` | 4,808,309 |
| WASM code | `AAAAB4Rse1brLq/tW/RDKc2nsAzChLqViB3LRYDDiQiuk0sI` | `0` | 4,808,309 |

Because `liveUntilLedgerSeq` is below the observed ledger for both entries, this fixture is expired and does not qualify for D1. Use a fresh or still-live Testnet WASM deployment with both TTLs ahead of the observed ledger. D1 does not restore archived entries or extend TTL.

## User-provided live candidate smoke sample — 2026-12-19

The user provided contract `CDVIKFJMGUXS4YBUBNN2WDRVHMNSS67GNG6XRXUQK522HJMSB23KI7U7`. The smoke reader returned `outcome: success` and `exitCode: 0` at observed ledger `6,328,014`:

| Entry | Ledger key | `liveUntilLedgerSeq` | Observed ledger | Remaining ledgers | Observed at (UTC) |
| --- | --- | ---: | ---: | ---: | --- |
| Instance | `AAAABgAAAAHqhRUsNS8uYDQLW6sONTsbKXvmab143pBXdaOlkg62pAAAABQAAAAB` | 6,448,966 | 6,328,014 | 120,952 | 2026-12-19T07:02:09.515Z |
| WASM code | `AAAABwys9bS13WnmCLxNHJn4mUpvvPF0eHd4vgVZzJKBYsXA` | 6,434,735 | 6,328,014 | 106,721 | 2026-12-19T07:02:09.515Z |

This confirms a live pair through the CLI reader. It remains a **candidate fixture** until an owner or editor tracks it through an active project Registry link and the hosted dashboard displays the same live readings for reviewer access.

## D1 reviewer handoff

Hosted qualification remains pending. A live CLI sample is recorded above, but no hosted project has yet shown that fixture in ContractOps for reviewer access, and GitHub has no matching public D1 pull request or CI run for the feature branch. The current local branch is `instawards/contractops-ttl/week-1`.

Before marking D1 complete, attach the following to the public D1 pull request:

- The hosted ContractOps project route and reviewer access instructions for project owners or editors and a read-only viewer. Grant access using the existing project-membership flow. Never include passwords, session tokens, or secret keys in the guide, PR, or evidence.
- The checksum-valid contract ID and the smoke report. Include the instance and WASM code keys, each `liveUntilLedgerSeq`, observed ledger, remaining ledgers, and UTC timestamp.
- A sanitized hosted dashboard screenshot and a paired comparison with the CLI sample. Preserve the observed ledger and timestamp for each separate read.
- Evidence that the owner or editor can track and refresh the fixture, that a viewer is read-only, and that untracking preserves the active Registry link. Leave the fixture tracked for review.
- Focused passing tests, the final feature revision, the agreed implementation base revision, all 18 planned sub-sprint commit IDs, the green CI run, and the matching deployed web and Convex revisions. The sprint plan sets a minimum of six focused tests.

Until the live hosted evidence, reviewer access, CI, public PR, and matching deployed revisions are verified, report the D1 gate as pending and state which evidence is available.
