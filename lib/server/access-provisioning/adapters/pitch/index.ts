import 'server-only'

import { normalizeIdentifier } from "../../diff"
import type {
  AdapterRole,
  DerivedAccess,
  AccessAdapter,
  AccessDiff,
  AccessDiffItem,
  ActualAccessRecord,
  AdapterCapabilities,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
  UnmappedIdentity,
} from "../../types"

export const PITCH_ADAPTER_ID = "pitch"
export const PITCH_DISPLAY_NAME = "Pitch (pitch.com)"
export const PITCH_DEFAULT_DOMAIN = "tum-blockchain.com"
export const PITCH_DEFAULT_RUNBOOK_URL = "https://app.pitch.com"

export const PITCH_PROVISIONING_NOTE =
  "Pitch (pitch.com) follows Google Workspace: everyone with a @tum-blockchain.com Google Workspace account signs in with Google and is an Admin, because the club's Pitch workspace is on the free plan. Pitch has no rules, credentials or provisioning of its own."

const PITCH_ADMIN_ROLE = "admin"

// Informational only: Pitch access follows Google sign-in, and everyone is an admin.
const PITCH_ROLES: readonly AdapterRole[] = [
  { id: PITCH_ADMIN_ROLE, label: "Admin", privileged: true },
]

/**
 * Everyone with a Google Workspace role is a Pitch admin, except a suspended account, which
 * cannot sign in. Pitch has no rules of its own.
 */
export const PITCH_DERIVED_FROM: DerivedAccess = {
  platformId: "google-workspace",
  role: PITCH_ADMIN_ROLE,
  exceptRoles: ["SUSPENDED"],
}

export interface PitchAdapterOptions {
  domain?: string
  runbookUrl?: string
}

const PITCH_CAPABILITIES: AdapterCapabilities = {
  canList: false,
  canGrant: false,
  canRevoke: false,
  canUpdateRole: false,
  supportsDryRun: true,
}

/**
 * Pitch (`pitch.com`) informational access adapter.
 *
 * Members automatically join the TBC Pitch workspace by signing in with their
 * `@tum-blockchain.com` Google Workspace account, so Pitch requires no API
 * credentials, no active synchronization, and no manual provisioning checklists.
 * Registered so Pitch is visibly tracked alongside all other club platforms on
 * the Access Management page.
 */
export function createPitchAdapter(
  options: PitchAdapterOptions = {},
): AccessAdapter {
  const domain = (options.domain ?? PITCH_DEFAULT_DOMAIN).trim().toLowerCase()
  const runbookUrl = options.runbookUrl ?? PITCH_DEFAULT_RUNBOOK_URL

  return {
    id: PITCH_ADAPTER_ID,
    displayName: PITCH_DISPLAY_NAME,
    mode: "manual",
    identityKey: "email",
    requiredSecrets: [],
    roles: PITCH_ROLES,
    derivedFrom: { ...PITCH_DERIVED_FROM },
    capabilities: { ...PITCH_CAPABILITIES },

    async listAccess(): Promise<ActualAccessRecord[]> {
      return []
    },

    async dryRunDiff(desired: DesiredEntitlement[]): Promise<AccessDiff> {
      const seen = new Set<string>()
      const unmappedIdentities: UnmappedIdentity[] = []
      let unchangedCount = 0

      for (const entry of desired) {
        const email = normalizeIdentifier(entry.email ?? "")
        if (!email) {
          unmappedIdentities.push({
            memberId: entry.memberId,
            email: entry.email ?? "",
            missingField: "email",
            reason: `Member ${entry.memberId} is missing an email address for Pitch (${domain}) Google sign-in`,
          })
          continue
        }
        if (seen.has(email)) {
          continue
        }
        seen.add(email)
        unchangedCount += 1
      }

      return {
        adapterId: PITCH_ADAPTER_ID,
        generatedAt: new Date().toISOString(),
        toGrant: [],
        toRevoke: [],
        toUpdate: [],
        manualTasks: [],
        unchangedCount,
        unmappedIdentities,
        protectedSkipped: [],
      }
    },

    async grantAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      return items.map((item) => {
        ctx.logger?.info("Skipped Pitch grant (managed automatically via Google sign-in)", {
          adapterId: PITCH_ADAPTER_ID,
          identifier: item.identifier,
          domain,
        })
        return {
          adapterId: PITCH_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `No Pitch action required for ${item.identifier}: members get automatic access to ${PITCH_DISPLAY_NAME} (${runbookUrl}) via @${domain} Google sign-in. ${PITCH_PROVISIONING_NOTE}`,
        }
      })
    },

    async revokeAccess(
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> {
      return items.map((item) => {
        ctx.logger?.info("Skipped Pitch revoke (managed automatically via Google sign-in)", {
          adapterId: PITCH_ADAPTER_ID,
          identifier: item.identifier,
          domain,
        })
        return {
          adapterId: PITCH_ADAPTER_ID,
          action: item.action,
          identifier: item.identifier,
          outcome: "skipped",
          details: `No Pitch action required for ${item.identifier}: Pitch access follows @${domain} Google sign-in (${runbookUrl}). ${PITCH_PROVISIONING_NOTE}`,
        }
      })
    },

    async healthCheck(): Promise<AdapterHealthCheckResult> {
      return {
        ok: true,
        details: `${PITCH_DISPLAY_NAME} (${runbookUrl}) uses automatic @${domain} Google sign-in. ${PITCH_PROVISIONING_NOTE}`,
      }
    },
  }
}

export const pitchAdapter: AccessAdapter = createPitchAdapter()
