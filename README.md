<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/velo-logo-dark.png" />
  <img src="apps/web/public/velo-logo-light.png" alt="Velo logo" width="160" />
</picture>

# Velo

### Application operations layer for Stellar

**Build on Stellar. Operate with Velo.**

Velo connects the workflows teams use to build, verify, observe, pay, and settle on Stellar, so they can focus on their applications without assembling the supporting infrastructure from scratch. Its Testnet dashboard and SDK help teams register projects, publish official contract addresses, inspect Soroban activity, sponsor transaction fees, and accept payments through hosted checkout with ledger verification and signed webhooks.

![Status](https://img.shields.io/badge/Status-Testnet_Alpha-18181b?style=flat-square)
![Stellar](https://img.shields.io/badge/Stellar-Soroban-7d00ff?style=flat-square&logo=stellar&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=next.js&logoColor=white)
![Convex](https://img.shields.io/badge/Convex-Backend-ee342f?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-Soroban-dea584?style=flat-square&logo=rust&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)

[Open Velo](https://www.velo-build.dev) · [Run locally](#run-velo-locally) · [Hackathon walkthrough](#build-your-bridge-hackathon) · [Stellar tools](#how-velo-uses-stellar) · [SDK](packages/velo-sdk/README.md)

[Try the Velo Pay demo](https://pay-demo.velo-build.dev) · [Watch the Velo demo](https://drive.google.com/file/d/107x4hT5K62JJQgdY86fTTpYWtwDVUQF0/view?usp=drive_link) · [Deploy contracts](#-deploy-smart-contracts)

</div>

> [!IMPORTANT]
> **Velo is alpha software for Stellar Testnet.** In-house Stellar checkout, ledger verification, and merchant webhooks are implemented, with live end-to-end qualification still in progress. Integration with a new Philippine payment provider is underway; settlement is not available yet.

---

## Build Your Bridge Hackathon

The demo pairs passkey onboarding with an on-chain price quote in Gas Station. Builders can create a smart account without a seed phrase and see the approximate USD value of their project’s daily XLM sponsorship cap.

| Ecosystem tool | What Velo uses it for |
| --- | --- |
| **Passkey Kit / Smart Wallets** | Stellar’s `smart-account-kit` creates and reconnects WebAuthn smart accounts on Testnet. Velo authenticates them with SEP-45 and uses passkeys to authorize supported Soroban operations such as project registration. [Smart-account integration](apps/web/core/stellar/smart-account-kit.ts) · [SEP-45 contract](contracts/web_auth/README.md) |
| **Reflector** | Gas Station reads the Reflector XLM/USD oracle through a Soroban RPC simulation. The Activity tab shows a USD estimate and the quote’s UTC timestamp beside the daily cap. Sponsorship accounting uses the exact XLM cap. [Oracle endpoint](apps/web/app/api/gas/xlm-usd/route.ts) · [Gas Station UI](apps/web/features/projects/gas-telemetry.tsx) |

1. Open a running Velo instance from this branch in a browser that supports passkeys. Select **Continue with Passkey** to create or reconnect a Testnet smart account.
2. Open a project with a Gas Station daily cap configured, then go to **Gas Station → Activity → Daily cap**.
3. Look for the XLM amount, its approximate USD value, and the Reflector quote timestamp. If the quote is stale or unavailable, the card shows the XLM cap alone.

For a local walkthrough with a simulated quote, use the [Gas Station browser demo](#gas-station-browser-demo).

## 📱 Velo on Mobile

A compact tour of Velo's Testnet alpha—from project setup and registry proof to observability and
developer integration. The settlement screenshot is retained as historical product evidence.

<details open>
<summary><strong>Start and configure</strong></summary>
<br>
<table>
  <tr>
    <td align="center" width="33%">
      <a href="screenshots/mobile_landing.png"><img src="screenshots/mobile_landing.png" alt="Velo mobile landing page with Testnet launch calls to action" width="250" /></a>
      <br><strong>Landing page</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_dashboard.png"><img src="screenshots/mobile_dashboard.png" alt="Velo mobile project dashboard showing contracts, events, webhook health, and payments" width="250" /></a>
      <br><strong>Project dashboard</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_apikeys.png"><img src="screenshots/mobile_apikeys.png" alt="Velo mobile API key management and available endpoint list" width="250" /></a>
      <br><strong>API keys</strong>
    </td>
  </tr>
</table>
</details>

<details>
<summary><strong>Verify and connect</strong></summary>
<br>
<table>
  <tr>
    <td align="center" width="33%">
      <a href="screenshots/mobile_public_proof.png"><img src="screenshots/mobile_public_proof.png" alt="Velo mobile public proof page showing registry-backed project details" width="250" /></a>
      <br><strong>Public project proof</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_contracts.png"><img src="screenshots/mobile_contracts.png" alt="Velo mobile official contracts page listing active Soroban contracts" width="250" /></a>
      <br><strong>Official contracts</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_wallets.png"><img src="screenshots/mobile_wallets.png" alt="Velo mobile wallet configuration with supported Stellar wallets selected" width="250" /></a>
      <br><strong>Wallet configuration</strong>
    </td>
  </tr>
</table>
</details>

<details>
<summary><strong>Observe and deliver</strong></summary>
<br>
<table>
  <tr>
    <td align="center" width="33%">
      <a href="screenshots/mobile_events.png"><img src="screenshots/mobile_events.png" alt="Velo mobile events page with contract filters and recent activity" width="250" /></a>
      <br><strong>Contract events</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_debug.png"><img src="screenshots/mobile_debug.png" alt="Velo mobile transaction debugger awaiting a Stellar Testnet transaction hash" width="250" /></a>
      <br><strong>Transaction debugger</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_webhooks.png"><img src="screenshots/mobile_webhooks.png" alt="Velo mobile webhook settings with endpoint, signing secret, and event controls" width="250" /></a>
      <br><strong>Webhook delivery</strong>
    </td>
  </tr>
</table>
</details>

<details>
<summary><strong>Integrate and review history</strong></summary>
<br>
<table>
  <tr>
    <td align="center" width="33%">
      <a href="screenshots/mobile_integration.png"><img src="screenshots/mobile_integration.png" alt="Velo mobile developer integration page with server-side checkout code" width="250" /></a>
      <br><strong>Developer integration</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_docs.png"><img src="screenshots/mobile_docs.png" alt="Velo mobile SDK documentation introduction with Node.js example" width="250" /></a>
      <br><strong>SDK documentation</strong>
    </td>
    <td align="center" width="33%">
      <a href="screenshots/mobile_settlement.png"><img src="screenshots/mobile_settlement.png" alt="Archived Velo settlement demo page" width="250" /></a>
      <br><strong>Historical settlement demo</strong>
    </td>
  </tr>
</table>
</details>

## 🧩 Why Velo

Building a Stellar application is only the beginning. Teams still need to prove which contracts are official, inspect live behavior, accept payments, verify payments against the ledger, and notify merchant systems.

Those jobs often end up fragmented across scripts, dashboards, providers, and manual runbooks. Velo brings them into one developer-first operating layer.

## 🔁 The Velo Operating Loop

**Build → Verify → Observe → Pay**

| Capability     | What Velo helps you do                                                                                      | Alpha status               |
| -------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------- |
| 🛠️ **Build**   | Connect supported Stellar operations through APIs, SDKs, project workspaces, Gas Station, and Playground.    | Implemented alpha          |
| ✅ **Verify**  | Link wallet authorization and on-chain provenance to the project and contracts an owner claims as official. | Live validation pending    |
| 📡 **Observe** | Inspect Testnet transactions, monitor contract events, and review signed webhook delivery.                  | Live qualification pending |
| 💳 **Pay**     | Create hosted Stellar checkout flows and return ledger-verified payment state to an application.            | Code-complete; E2E pending |
| 🏦 **Settlement route** | Integration with a new Philippine payment provider is underway; settlement is not available yet. | Integration underway |

Start with Velo Pay, then use the wider platform as your Stellar application grows.

## ✨ What You Can Do Today

- **Manage project identity and lifecycle** with Registry-backed identity, official contract references,
  owner-scoped names, and owner-only retirement.
- **Activate payment access** through `VeloPayAccess`, which checks project state through the Registry contract.
- **Sponsor eligible Stellar Testnet fees** with Gas Station: owners fund a managed relayer, set a daily XLM
  cap, per-wallet hourly request quota, and allowed-contract list, then explicitly activate or pause
  sponsorship. dApps integrate through the server-side API, SDK, or Express and Next.js examples.
- **Explore Soroban contracts** in Playground by loading live specs, simulating calls, reviewing exact XDR,
  and invoking eligible calls on Testnet with a wallet. Mainnet is limited to inspection and simulation.
- **Create PaymentIntents** through the Velo API or the server-side `@carts1024/velo-sdk`, with idempotency and in-house Stellar routing.
- **Send customers to hosted checkout** where they connect a wallet and submit a Stellar Testnet payment.
- **Trust ledger evidence, not browser callbacks**: only the backend scanner can promote a payment to `paid` after verification.
- **Deliver signed webhooks** with HMAC-SHA256 signatures, retries, secret rotation, and delivery logs.
- **Debug transactions and monitor contracts** from the same project workspace.
- **Use project-configured wallets** through `@carts1024/velo-wallets` browser, React, and custom-element
  integrations.
- **Track Velo credits and top-ups** through policy-gated billing controls; Mainnet enforcement remains gated.

## How Velo Uses Stellar

| Stellar tool | How Velo uses it |
| --- | --- |
| **Stellar Wallets Kit and SEP-10** | Connects classic wallets and verifies wallet ownership with a signed SEP-10 challenge before Velo issues a session. |
| **Stellar SDK and Horizon** | Build, submit, and inspect classic Stellar transactions for checkout in native XLM and issued assets. |
| **Stellar RPC and Soroban** | Load contract specs, simulate calls in Playground, monitor contract events, and verify ledger results. |
| **Soroban SDK** | Implements VeloRegistry, VeloPayAccess, and the SEP-45 web-auth contract in Rust. |
| **Stellar FeeBump transactions** | Let Gas Station sponsor eligible Testnet transactions under a project’s fee cap and contract allowlist. |

See the [hackathon integrations](#build-your-bridge-hackathon) for the passkey SDK, SEP-45, and Reflector.

## 💡 Innovation and Differentiation

Velo composes Stellar primitives into application-ready workflows while keeping authorization and
payment truth verifiable on-chain. Its differentiation is the operating model around Stellar, not a
claim to replace wallets, Horizon, RPC providers, anchors, or the Stellar SDK.

- **One operating loop:** project provenance, payment access, hosted checkout, ledger verification,
  contract monitoring, and signed webhooks share one project context.
- **Ledger evidence over client trust:** the checkout UI can submit a transaction, but only backend
  verification can finalize the payment.
- **Contracts plus operations:** Soroban authorization is connected to the API, SDK, checkout, event
  monitoring, and webhook surfaces that application teams need around a contract.
- **A progressive integration path:** teams can start with hosted Testnet checkout and adopt deeper
  infrastructure as their identity, payment, observability, and data requirements grow.
- **Explicit evidence boundaries:** implemented code, live-qualification work, roadmap commitments,
  and exploratory ideas are labeled separately.

## 👥 Who Velo Is For

- Stellar and Soroban teams that need an operational layer beyond contract deployment.
- Hackathon and early-stage builders who need a credible payment workflow quickly.
- Merchant platforms integrating stablecoin checkout and signed payment notifications.
- Operators validating transaction, webhook, contract, and settlement behavior.
- Ecosystem reviewers checking project ownership and official contract provenance.

## 📈 Go to Market

Velo's initial go-to-market is **B2B developer infrastructure for Stellar**. Its target customers are
fintechs, wallets, merchant platforms, anchors, and application teams that need payment and
operational capabilities without assembling every surrounding Stellar integration themselves.

1. **B2B design partners:** work with a small group of Testnet teams that have concrete checkout,
   verification, webhook, or settlement requirements. Track time to first successful payment,
   checkout completion, webhook delivery, and integration feedback.
2. **Technical pilots:** use the SDK, examples, documentation, and hosted flow to prove repeatable
   integrations and turn design-partner needs into reusable infrastructure.
3. **Ecosystem partnerships:** distribute those capabilities through direct developer outreach,
   hackathons, ecosystem programs, and integrations with wallets, anchors, payment providers, and
   Stellar applications.
4. **Production contracts:** introduce supported deployment paths, reliability targets, and
   usage-based or platform pricing only after the necessary security, compliance, partner,
   Mainnet-readiness, and operational work is complete.

The initial business model and the longer-term payment use case are distinct: Velo can serve
businesses as an infrastructure platform first, then expand into B2B payment workflows such as
supplier payments, enterprise payouts, and cross-border settlement as SEP-31, anchor connectivity,
and production settlement mature. The product wedge is verifiable checkout and payment operations;
the infrastructure expansion path includes shared SEP, account, transaction-sponsorship, RPC,
indexing, and developer-operations services.

## 🧭 How Velo Fits Together

```mermaid
flowchart LR
  Merchant[Developer or merchant] --> Console[Velo console]
  Merchant --> SDK[Velo API and SDK]
  Customer[Customer wallet] --> Checkout[Hosted checkout]

  Console --> Backend[Convex backend]
  SDK --> Backend
  Checkout --> Backend

  Console --> Contracts[VeloRegistry and VeloPayAccess]
  Console --> Playground[Contract Playground]
  SDK --> Gas[Gas Station API]
  Gas --> Backend
  Checkout --> Stellar[Stellar Testnet]
  Playground --> Stellar
  Contracts --> Stellar
  Backend --> Stellar

  Backend --> Webhooks[Signed merchant webhooks]
```

The browser can submit a payment, but it cannot declare success. Velo verifies the transaction from the backend before updating the PaymentIntent and dispatching `payment.succeeded`.

## 🔗 Current Testnet Contracts

| Contract        | Address                                                    | Explorer                                                                                                                            |
| --------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `VeloRegistry`  | `CDIWR3WQ7DKQORRRAZOTWFQ2AOZZOFFNA3CUTL5CJPL4JVZ2GMF27V37` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CDIWR3WQ7DKQORRRAZOTWFQ2AOZZOFFNA3CUTL5CJPL4JVZ2GMF27V37) |
| `VeloPayAccess` | `CAXMXAWM7QSW57TE3MG2DQI6ZG4UQPYK3VGPMF5K7XO5ASEEJ7IXL7RH` | [View on Stellar Expert](https://stellar.expert/explorer/testnet/contract/CAXMXAWM7QSW57TE3MG2DQI6ZG4UQPYK3VGPMF5K7XO5ASEEJ7IXL7RH) |

These alpha Testnet addresses come from [`deployments/testnet.json`](deployments/testnet.json) and may be
replaced as Velo evolves. After a redeployment, update this table, the application environment, and the
contract-specific READMEs together.

## 🛠️ Tech Stack

- **Web:** Next.js 16, React 19, TypeScript 5.9, App Router, Tailwind CSS.
- **Backend:** Convex queries, mutations, actions, crons, and wallet-address sessions verified through Convex custom JWTs.
- **Stellar:** Stellar Wallets Kit, `@stellar/stellar-sdk`, Horizon, Stellar RPC, and Testnet.
- **Smart contracts:** Rust, `soroban-sdk`, `VeloRegistry`, and `VeloPayAccess`.
- **Developer experience:** `@carts1024/velo-sdk`, `@carts1024/velo-wallets`, REST APIs, signed webhooks, and Express and Next.js examples.
- **Settlement:** Integration with a new Philippine payment provider is underway; the Settlement route remains unavailable until it is ready.
- **Tooling:** pnpm workspaces, Turborepo, oxlint, oxfmt, Husky, and GitHub Actions.

## Run Velo Locally

### Prerequisites

- Node.js 22 or newer and pnpm `11.24.0`, as pinned in [package.json](package.json).
- A Convex development deployment for live dashboard use. The browser demo below uses fixtures.
- A supported Stellar Testnet wallet or a browser with passkey support for live sign-in. Live payments and other transactions that pay fees require Testnet XLM.

### 1. Install the workspace

From the repository root, install dependencies and copy the web environment template. If you already have `apps/web/.env.local`, use your existing file.

```bash
pnpm install
cp -n apps/web/.env.example apps/web/.env.local
```

### 2. Connect a Convex development deployment

In `apps/web/.env.local`, set `NEXT_PUBLIC_CONVEX_URL` to your development deployment URL and use the following local settings. The contract IDs match the [Testnet deployment manifest](deployments/testnet.json).

```dotenv
NEXT_PUBLIC_CONVEX_URL=https://your-deployment.convex.cloud
NEXT_PUBLIC_APP_URL=http://localhost:3000
NEXT_PUBLIC_STELLAR_NETWORK=testnet
NEXT_PUBLIC_STELLAR_RPC_URL=https://soroban-testnet.stellar.org
NEXT_PUBLIC_VELO_REGISTRY_CONTRACT_ID=CDIWR3WQ7DKQORRRAZOTWFQ2AOZZOFFNA3CUTL5CJPL4JVZ2GMF27V37
NEXT_PUBLIC_VELO_PAY_ACCESS_CONTRACT_ID=CAXMXAWM7QSW57TE3MG2DQI6ZG4UQPYK3VGPMF5K7XO5ASEEJ7IXL7RH
VELO_AUTH_ISSUER=http://localhost:3000
```

For a new local setup, generate an ES256 signing key. This command replaces the blank template value in `apps/web/.env.local`. Keep that key local to the web server.

```bash
node --input-type=module <<'NODE'
import { generateKeyPairSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const path = "apps/web/.env.local";
const env = readFileSync(path, "utf8");
if (!/^VELO_AUTH_JWT_PRIVATE_KEY_PEM=$/m.test(env)) {
  throw new Error("Expected an empty VELO_AUTH_JWT_PRIVATE_KEY_PEM in apps/web/.env.local");
}
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
const setting = `VELO_AUTH_JWT_PRIVATE_KEY_PEM=${JSON.stringify(pem)}`;
writeFileSync(path, env.replace(/^VELO_AUTH_JWT_PRIVATE_KEY_PEM=$/m, setting));
NODE
```

### 3. Start the web app and backend

```bash
pnpm --filter web dev
```

With the web server running, print a data URI for the local public signing key. Set the resulting value as `VELO_AUTH_JWKS` in your **Convex development deployment** and set `VELO_AUTH_ISSUER` there to `http://localhost:3000`. Use the [Convex environment template](packages/backend/.env.example) for backend feature settings.

```bash
curl -fsS http://localhost:3000/api/auth/wallet/jwks |
  node -p '"data:application/json;base64," + require("node:fs").readFileSync(0).toString("base64")'
```

In another terminal, select the same Convex deployment if prompted and sync the backend functions.

```bash
pnpm --filter @repo/backend dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in with a Testnet wallet. For passkey sign-in, use `localhost` consistently, enable `NEXT_PUBLIC_ENABLE_PASSKEYS`, and set `NEXT_PUBLIC_VELO_WEB_AUTH_CONTRACT_ID` to the [deployed Testnet web-auth contract](contracts/web_auth/README.md#current-testnet-deployment). Remove the `NEXT_PUBLIC_WEBAUTHN_VERIFIER_CONTRACT_ID` example line to use the verifier default in code. Creating a new smart account requires a configured Testnet relayer or the kit’s funded Testnet fee payer. [Web environment template](apps/web/.env.example)

For optional WalletConnect sign-in, set `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` and add the exact app origin to the project’s allowed origins in Reown. [Stellar Wallets Kit WalletConnect setup](https://stellarwalletskit.dev/wallets/wallet-connect.html)

### Gas Station browser demo

After installing workspace dependencies, run the focused browser walkthrough with a fixture project and a simulated quote. It exercises the estimate and its fallback without a live Convex project or a wallet.

```bash
pnpm --filter web exec playwright install chromium
NEXT_PUBLIC_CONVEX_URL=https://fixture.convex.cloud \
  pnpm --filter web test:e2e:gas --project=chromium --grep Reflector
```

### Try the merchant SDK

```ts
import { Velo } from "@carts1024/velo-sdk";

const velo = new Velo({
  apiKey: process.env.VELO_API_KEY!,
  environment: "testnet",
});

const session = await velo.checkout.sessions.create({
  amount: "10.00",
  asset: "native",
  description: "Velo Testnet checkout",
  successUrl: "http://localhost:3000/success",
  cancelUrl: "http://localhost:3000/cancel",
});

console.log(session.checkoutUrl);
```

Continue with the [SDK checkout guide](packages/velo-sdk/README.md#creating-a-checkout-session), [Express example](examples/express/README.md), or [Next.js App Router example](examples/nextjs-app-router/README.md).

## 🧪 Test and Validate

Run the JavaScript and TypeScript quality gates from the repository root:

```bash
pnpm lint:fix
pnpm test
pnpm build
```

After changing the Convex schema or functions, run `pnpm convex:codegen` with
your development deployment configured and commit the changes under
`packages/backend/convex/_generated`. This command applies the same formatting
used by CI.

Run both Soroban contract suites:

```bash
cargo test --manifest-path contracts/registry/Cargo.toml
cargo test --manifest-path contracts/pay_access/Cargo.toml
```

Build the contract WASM artifacts:

```bash
stellar contract build --manifest-path contracts/registry/Cargo.toml
stellar contract build --manifest-path contracts/pay_access/Cargo.toml
```

## ⚡ Performance and Benchmarking

On July 15, 2026, Velo measured the hosted PaymentIntent-creation endpoint from `us-east-1`. The run
measured each HTTP request from its start until a valid payment-intent response was received from
`https://run-velo.vercel.app`.

| Observed metric           |        Result |
| ------------------------- | ------------: |
| Attempted requests        |         3,000 |
| Successful requests       |  3,000 (100%) |
| Errors / dropped requests |         0 / 0 |
| Successful throughput     | 10 requests/s |
| p50 latency               |      85.14 ms |
| p95 latency               |     108.11 ms |
| p99 latency               |     176.19 ms |
| Maximum latency           |     565.03 ms |

The workload used 10 warmup requests, 3,000 measured requests, a target rate of 10 requests per
second, concurrency of 25, and a 10-second request timeout. The capture ran on Node.js `v20.20.2` and
is recorded locally as
`benchmarks/reports/velo-us-east-1-2026-07-15T02-47-16-859Z.json` with its 3,000-sample raw NDJSON
artifact.


## 🚢 Deploy Smart Contracts

The deployment script releases both Velo contracts as an ordered, non-atomic sequence. It deploys
`VeloRegistry` first, deploys `VeloPayAccess`, initializes PayAccess with the Registry contract ID,
runs read-only smoke checks, and writes a deployment manifest. If a later step fails, earlier
successful uploads or deployments remain on the network and must be recorded before retrying.

> [!CAUTION]
> Velo remains Testnet alpha software. Mainnet support in the script provides guarded deployment
> mechanics; it does not mean the contracts have completed production security, audit, custody, or
> operational-readiness requirements.

### Prerequisites

Install the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) and configure a funded CLI
identity for the target network. Pass the identity name to the script—never place a secret key or
seed phrase in the command.

For Testnet, create and fund an identity:

```bash
stellar keys add deployer
stellar keys fund deployer --network testnet
```

### Deploy to Testnet

Preview the contract test, build, deployment, initialization, and smoke-check commands without
executing them:

```bash
pnpm contracts:deploy --network testnet --dry-run
```

Deploy both contracts:

```bash
pnpm contracts:deploy --network testnet --source deployer
```

The deployment runs both Rust contract suites and builds optimized, locked WASM artifacts by
default. Use `--skip-tests` only if the same commit has already passed its contract tests. Use
`--skip-build` only when the expected optimized artifacts already exist.

### Deploy to Mainnet

Before deploying to Mainnet, complete the security and operational checklist in the
[contract deployment guide](contracts/README.md#mainnet). At minimum, verify the reviewed commit on
Testnet, review authorization and storage paths, establish deployer key custody and incident
procedures, and obtain independent peer review. High-value deployments also require an appropriate
audit or documented risk acceptance.

Preview the Mainnet plan:

```bash
pnpm contracts:deploy --network mainnet --dry-run
```

After completing the readiness checklist, deploy with the explicit Mainnet acknowledgement:

```bash
pnpm contracts:deploy \
  --network mainnet \
  --source production-deployer \
  --confirm-mainnet
```

The script locks the canonical passphrase for the selected network and refuses a live Mainnet
deployment without `--confirm-mainnet`.

### Record the deployment

A successful deployment writes `deployments/<network>.json`, containing the deployment time, Git
commit, deployer public key, contract IDs, and uploaded WASM hashes. The command also prints the
values to configure in the web and backend environments:

```bash
NEXT_PUBLIC_VELO_REGISTRY_CONTRACT_ID=<registry_contract_id>
NEXT_PUBLIC_VELO_PAY_ACCESS_CONTRACT_ID=<pay_access_contract_id>
VELO_PAY_ACCESS_CONTRACT_ID=<pay_access_contract_id>
```

See the [full contract deployment guide](contracts/README.md) for optional flags, safety checks, and
manifest details.

## 🗺️ Roadmap and Upcoming Features

Roadmap items describe current direction and may change as Velo learns from alpha users. They are not
claims of present availability.

### Payments, identity, and accounts

- SEP-10 authentication infrastructure.
- Smart-account infrastructure.
- SEP-24 deposit and withdrawal infrastructure.

### Standards and developer tooling

- SDK support for SEP-6, SEP-10, SEP-24, SEP-31, SEP-38, and SEP-45.
- Broader developer-operations infrastructure.

### Network and operations infrastructure

- Full Stellar RPC gateway.
- Distributed indexing layer.
- Production request logs and operational visibility.

### Exploring

- Deeper integration with Stellar Anchors.
- A reusable Stellar Anchor SDK, subject to findings from that exploration.

## 📦 Repository Map

```text
.
├── apps/web                 # Next.js application, console, checkout, and public pages
├── packages/backend         # Convex schema, functions, actions, crons, and tests
├── packages/observability   # Shared telemetry and redaction helpers
├── packages/stellar         # Stellar transaction and contract helpers
├── packages/ui              # Shared React components and styles
├── packages/velo-sdk        # Public alpha server-side SDK
├── packages/velo-wallets    # Browser, React, and custom-element wallet package
├── contracts/registry       # Soroban project registry contract
├── contracts/pay_access     # Soroban payment-access contract
├── examples                 # Express and Next.js merchant integrations
└── docs                     # Product, architecture, operations, and demo documentation
```

## 📚 Documentation

- [Velo SDK](packages/velo-sdk/README.md) covers checkout, Gas Station sponsorship, and webhook verification.
- [Velo Wallets](packages/velo-wallets/README.md) covers browser, React, and custom-element wallet integrations.
- [Backend setup](packages/backend/convex/README.md) and [deployment variables](packages/backend/.env.example) cover Convex.
- [Soroban contracts](contracts/README.md) covers Registry, PayAccess, and deployment. [SEP-45 web auth](contracts/web_auth/README.md) covers passkey account verification.

## ⚠️ Alpha Boundaries

Before evaluating Velo, keep these constraints in view:

- Payment flows target Stellar Testnet.
- The Testnet contract IDs above still require explicit configuration and validation in each hosted environment.
- Checkout code is implemented, but the full wallet-to-webhook path still needs live rehearsal on target devices.
- Provider settlement is not available yet. Integration with a new Philippine payment provider is underway; historical PDAX records remain accessible.
- Mainnet settlement, production compliance workflows, and production custody are not implemented.
- Public API rate limiting still needs distributed production hardening.

## 🤝 Contributing

Keep changes focused, follow the existing package boundaries, and add tests beside the behavior you change. Before opening a pull request, run the relevant package tests plus `pnpm lint:fix` and `pnpm build`. Include screenshots for visible UI changes and link the relevant product or architecture document when applicable.

## 📄 License

MIT
