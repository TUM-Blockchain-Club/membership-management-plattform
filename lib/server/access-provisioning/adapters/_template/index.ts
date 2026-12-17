import 'server-only'

/**
 * Copy-paste starter template for a new Central Access Provisioning adapter.
 *
 * How to use:
 * 1. Copy this directory to `adapters/<your-platform>/` (lowercase slug, e.g. `adapters/vercel/`).
 * 2. Replace `example-tool` with your tool's slug, update `requiredSecrets`, and implement
 *    `listAccess`, `grantAccess`, and `revokeAccess` against the tool's API.
 * 3. Register your adapter with 1 line in `adapters/index.ts`.
 * 4. Add a contract test file under `tests/access-provisioning/<your-platform>.test.mjs`.
 *
 * Do NOT register this template adapter in `adapters/index.ts`.
 */

import { computeAccessDiff } from "../../diff"
import type {
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
} from "../../types"

const TEMPLATE_ADAPTER_ID = "example-tool"
const API_TOKEN_SECRET_NAME = "example-tool.api.token"
const API_TOKEN_ENV_VAR = "EXAMPLE_TOOL_API_TOKEN"

const PROTECTED_IDENTIFIERS = ["it@tum-blockchain.com"] as const
const PROTECTED_ROLES = ["owner"] as const

export const templateAdapter: AccessAdapter = {
  id: TEMPLATE_ADAPTER_ID,
  displayName: "Example Tool (Template)",
  mode: "automated",
  identityKey: "email",
  requiredSecrets: [
    {
      name: API_TOKEN_SECRET_NAME,
      description: "Club role-account API token for Example Tool",
      envVar: API_TOKEN_ENV_VAR,
      required: true,
    },
  ],
  // Every role a rule may assign; `id` is the exact stored `target_role`.
  roles: [
    { id: "member", label: "Member", privileged: false },
    { id: "admin", label: "Admin", privileged: true },
  ],
  capabilities: {
    canList: true,
    canGrant: true,
    canRevoke: true,
    canUpdateRole: true,
    supportsDryRun: true,
  },

  async listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]> {
    const token = await ctx.secrets.requireSecret(
      API_TOKEN_SECRET_NAME,
      API_TOKEN_ENV_VAR,
    )
    ctx.logger?.info("Listing Example Tool access", {
      adapterId: TEMPLATE_ADAPTER_ID,
      tokenPresent: Boolean(token),
    })

    // TODO: Call the platform API using `token` and map each member to ActualAccessRecord.
    return []
  },

  async dryRunDiff(
    desired: DesiredEntitlement[],
    ctx: AdapterContext,
  ): Promise<AccessDiff> {
    const actual = await this.listAccess(ctx)
    return computeAccessDiff({
      adapterId: this.id,
      identityKey: this.identityKey,
      desired,
      actual,
      protectedIdentifiers: PROTECTED_IDENTIFIERS,
      protectedRoles: PROTECTED_ROLES,
    })
  },

  async grantAccess(
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> {
    if (items.length === 0) {
      return []
    }

    await ctx.secrets.requireSecret(API_TOKEN_SECRET_NAME, API_TOKEN_ENV_VAR)

    return items.map((item) => {
      if (ctx.dryRun) {
        return {
          adapterId: this.id,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: "Dry-run mode enabled; no external grant performed.",
        }
      }

      // TODO: Perform the platform API invite / role grant here.
      return {
        adapterId: this.id,
        action: item.action,
        identifier: item.identifier,
        outcome: "applied",
        details: `Granted ${item.desiredRole ?? "default"} role.`,
      }
    })
  },

  async revokeAccess(
    items: AccessDiffItem[],
    ctx: AdapterContext,
  ): Promise<ProvisioningResult[]> {
    if (items.length === 0) {
      return []
    }

    await ctx.secrets.requireSecret(API_TOKEN_SECRET_NAME, API_TOKEN_ENV_VAR)

    return items.map((item) => {
      if (ctx.dryRun) {
        return {
          adapterId: this.id,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: "Dry-run mode enabled; no external revocation performed.",
        }
      }

      // TODO: Perform the platform API member removal here.
      return {
        adapterId: this.id,
        action: item.action,
        identifier: item.identifier,
        outcome: "applied",
        details: `Revoked ${item.currentRole ?? "existing"} access.`,
      }
    })
  },

  async healthCheck(ctx: AdapterContext): Promise<AdapterHealthCheckResult> {
    const hasToken = await ctx.secrets.hasSecret(
      API_TOKEN_SECRET_NAME,
      API_TOKEN_ENV_VAR,
    )
    return {
      ok: hasToken,
      details: hasToken
        ? "API token is configured."
        : `Missing required secret "${API_TOKEN_SECRET_NAME}".`,
    }
  },
}
