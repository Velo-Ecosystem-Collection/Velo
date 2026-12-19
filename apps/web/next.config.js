import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

const gasFixtureFlag = "VELO_GAS_E2E_FIXTURES";
const contractOpsFixtureFlag = "VELO_CONTRACTOPS_E2E_FIXTURES";

function fixturePath(fileName) {
  return `./e2e/fixtures/${fileName}`;
}

export function createNextConfig(phase, enabled = process.env[gasFixtureFlag] === "1") {
  const walletAuthFixture = process.env.VELO_WALLET_AUTH_E2E_FIXTURES;
  if (walletAuthFixture === "1" || walletAuthFixture === "noir") {
    if (phase !== PHASE_DEVELOPMENT_SERVER || enabled) {
      throw new Error("Wallet auth fixtures require an isolated development server");
    }
    return {
      distDir: ".next-wallet-auth-e2e",
      turbopack: {
        resolveAlias: {
          "@/core/app-shell": fixturePath("wallet-auth-shell.tsx"),
          ...(walletAuthFixture === "1" && {
            "@/core/wallet/wallet-kit": fixturePath("wallet-auth-kit.ts"),
            "@creit-tech/stellar-wallets-kit": fixturePath("wallet-auth-kit.ts"),
          }),
          "convex/react": fixturePath("wallet-auth-convex.tsx"),
        },
      },
    };
  }
  if (enabled && phase !== PHASE_DEVELOPMENT_SERVER) {
    throw new Error(`${gasFixtureFlag} is development-server-only and cannot be enabled here`);
  }

  if (!enabled) return {};

  return {
    distDir: ".next-gas-e2e",
    turbopack: {
      resolveAlias: {
        "@/core/wallet/wallet-provider": fixturePath("wallet-provider.tsx"),
        "@/core/providers/convex-provider": fixturePath("convex-provider.tsx"),
        "convex/react": fixturePath("convex-react.tsx"),
      },
    },
  };
}

export default function nextConfig(phase) {
  if (process.env[contractOpsFixtureFlag] === "1") {
    if (phase !== PHASE_DEVELOPMENT_SERVER) {
      throw new Error(`${contractOpsFixtureFlag} is development-server-only`);
    }
    return {
      distDir: ".next-contractops-e2e",
      turbopack: {
        resolveAlias: {
          "@/core/wallet/wallet-provider": fixturePath("wallet-provider.tsx"),
          "@/core/providers/convex-provider": fixturePath("convex-provider.tsx"),
          "convex/react": fixturePath("convex-react.tsx"),
        },
      },
    };
  }
  return createNextConfig(phase);
}
