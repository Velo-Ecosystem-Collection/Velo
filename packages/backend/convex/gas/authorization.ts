import { assertValidAccountAddress, assertValidPublicKey } from "@repo/stellar/validation";
import { v } from "convex/values";

import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { ProjectRole } from "../playground_projects/helpers";

import { canUseGasApi } from "../api_keys/helpers";
import { requireProjectRole } from "../playground_projects/helpers";
import { requireIdentity } from "../projects/helpers";

/** Capabilities available to authenticated Gas console callers. */
export type GasConsoleCapability = "read" | "updatePolicy" | "updateRelayer";

const minimumRoleByCapability: Record<GasConsoleCapability, ProjectRole> = {
  read: "viewer",
  updatePolicy: "editor",
  updateRelayer: "owner",
};

const GAS_API_KEY_HASH_PATTERN = /^[a-f0-9]{64}$/;

export type GasApiKeyAuthorizationResult =
  | {
      authorized: true;
      apiKeyId: Id<"apiKeys">;
      projectId: Id<"projects">;
    }
  | { authorized: false };

export const gasApiKeyAuthorizationResultValidator = v.union(
  v.object({
    authorized: v.literal(true),
    apiKeyId: v.id("apiKeys"),
    projectId: v.id("projects"),
  }),
  v.object({ authorized: v.literal(false) }),
);

type GasApiKeyScope = Readonly<{
  apiKeyId: Id<"apiKeys">;
  apiKeyHash: string;
  projectId: Id<"projects">;
}>;

/**
 * Requires the authenticated caller's minimum role for a Gas console capability.
 * Identity and membership are always resolved by the shared project-role helper.
 */
export async function requireGasConsoleAccess(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
  capability: GasConsoleCapability,
) {
  if (!Object.prototype.hasOwnProperty.call(minimumRoleByCapability, capability)) {
    throw new Error("Invalid Gas console capability");
  }

  const minimumRole = minimumRoleByCapability[capability];

  return await requireProjectRole(ctx, projectId, minimumRole);
}

/** Owner funds access remains available after retirement so managed relayers can be emptied. */
export async function requireGasFundsOwnerAccess(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
) {
  const identity = await requireIdentity(ctx);
  const project = await ctx.db.get(projectId);
  if (!project) throw new Error("Project not found");
  let address: string;
  try {
    address = assertValidAccountAddress(String(identity.subject));
  } catch {
    throw new Error("Unauthorized");
  }
  if (
    project.ownerAddress !== address &&
    project.ownerTokenIdentifier !== identity.tokenIdentifier
  ) {
    throw new Error("Owner access required");
  }
  return { identity, project, address, role: "owner" as const };
}

/** Requires a classic Stellar wallet for operations that build wallet-signed payments. */
export async function requireGasClassicFundsOwnerAccess(
  ctx: QueryCtx | MutationCtx,
  projectId: Id<"projects">,
) {
  const access = await requireGasFundsOwnerAccess(ctx, projectId);
  try {
    assertValidPublicKey(access.address);
  } catch {
    throw new Error("Unauthorized: a classic Stellar wallet is required for this operation");
  }
  return access;
}

/**
 * Resolves a Gas API key to its stored project scope without exposing credentials
 * or the stored key document. The server boundary is expected to provide the
 * lowercase SHA-256 digest of the raw API key.
 */
export async function verifyApiKeyForGas(
  ctx: QueryCtx | MutationCtx,
  apiKeyHash?: unknown,
): Promise<GasApiKeyAuthorizationResult> {
  if (typeof apiKeyHash !== "string" || !GAS_API_KEY_HASH_PATTERN.test(apiKeyHash)) {
    return { authorized: false };
  }

  const matchingApiKeys = await ctx.db
    .query("apiKeys")
    .withIndex("by_key_hash", (q) => q.eq("keyHash", apiKeyHash))
    .take(2);
  // An ambiguous credential is never authorized. The bounded read also lets real
  // database failures propagate to the public action's dependency outcome.
  if (matchingApiKeys.length !== 1) return { authorized: false };
  const [apiKey] = matchingApiKeys;

  if (!apiKey || apiKey.revoked || !canUseGasApi(apiKey)) return { authorized: false };

  const project = await ctx.db.get(apiKey.projectId);
  if (!project) return { authorized: false };

  return {
    authorized: true,
    apiKeyId: apiKey._id,
    projectId: apiKey.projectId,
  };
}

/**
 * Revalidates the exact API-key/project scope immediately before a mutation writes.
 * The action-level lookup is not sufficient because the key may be revoked or the
 * supplied scope may be altered between the orchestration and write boundaries.
 */
export async function revalidateGasApiKeyScope(
  ctx: MutationCtx,
  args: GasApiKeyScope,
): Promise<boolean> {
  if (!GAS_API_KEY_HASH_PATTERN.test(args.apiKeyHash)) return false;

  const matchingApiKeys = await ctx.db
    .query("apiKeys")
    .withIndex("by_key_hash", (q) => q.eq("keyHash", args.apiKeyHash))
    .take(2);
  if (matchingApiKeys.length !== 1) return false;
  const [keyedApiKey] = matchingApiKeys;

  const apiKey = await ctx.db.get(args.apiKeyId);
  const project = await ctx.db.get(args.projectId);

  return Boolean(
    keyedApiKey &&
    apiKey &&
    project &&
    keyedApiKey._id === apiKey._id &&
    apiKey.keyHash === args.apiKeyHash &&
    apiKey.projectId === args.projectId &&
    canUseGasApi(apiKey) &&
    !apiKey.revoked,
  );
}
