# ContractOps Testnet operator and reviewer guide

This guide covers live inspection of a supported Soroban contract’s contract-instance and WASM-code TTL in Velo ContractOps. The first release is read-only and uses Stellar Testnet.

## Before you start

- Have a Velo project with an **active** official Registry link for the contract. An owner can add a link from the project’s **Contracts** page.
- Sign in to that project with an owner or editor account to start tracking, refresh, and untrack. A viewer can inspect readings without changing tracking.
- Confirm the public contract ID is a Stellar contract address on Testnet.

ContractOps reads the linked contract’s instance entry, discovers its WASM hash, then reads the instance and matching WASM code entries together. It does not extend TTL or change anything on Stellar.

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

Remaining ledgers at read time equals `liveUntilLedgerSeq − observedLedger`. Zero remaining ledgers is valid when the entry remains live through the observed ledger. A `liveUntilLedgerSeq` value of zero is invalid for the current ledger and is reported as **Unknown**. A partial result can provide one entry while the other remains **Unknown**. A failed refresh preserves the last successful readings and reports the latest attempt’s status separately. ContractOps does not currently configure a low-TTL warning threshold.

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

## D1 reviewer handoff

Hosted qualification remains pending. At the time of this guide, no hosted demo project with a live fixture has been supplied, and GitHub has no matching public D1 pull request or CI run for the feature branch. The current local branch is `instawards/contractops-ttl/week-1`.

Before marking D1 complete, attach the following to the public D1 pull request:

- The hosted ContractOps project route and reviewer access instructions for project owners or editors and a read-only viewer. Grant access using the existing project-membership flow. Never include passwords, session tokens, or secret keys in the guide, PR, or evidence.
- The checksum-valid contract ID and the smoke report. Include the instance and WASM code keys, each `liveUntilLedgerSeq`, observed ledger, remaining ledgers, and UTC timestamp.
- A sanitized hosted dashboard screenshot and a paired comparison with the CLI sample. Preserve the observed ledger and timestamp for each separate read.
- Evidence that the owner or editor can track and refresh the fixture, that a viewer is read-only, and that untracking preserves the active Registry link. Leave the fixture tracked for review.
- Focused passing tests, the final feature revision, the agreed implementation base revision, all 18 planned sub-sprint commit IDs, the green CI run, and the matching deployed web and Convex revisions. The sprint plan sets a minimum of six focused tests.

Until the live hosted evidence, reviewer access, CI, public PR, and matching deployed revisions are verified, report the D1 gate as pending and state which evidence is available.
