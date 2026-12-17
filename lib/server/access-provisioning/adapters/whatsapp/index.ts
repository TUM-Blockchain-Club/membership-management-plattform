import 'server-only'

import {
  createManualTaskAdapter,
  type ManualTaskAdapterConfig,
} from "../manual-task"
import type {
  AccessAdapter,
  AdapterRole,
  AccessDiffItem,
  AdapterContext,
  AdapterHealthCheckResult,
  DesiredEntitlement,
  ProvisioningResult,
} from "../../types"

export const WHATSAPP_ADAPTER_ID = "whatsapp"
export const WHATSAPP_DISPLAY_NAME = "WhatsApp Community & Groups"

// No API to check against: the rulebook lists the roles the seeded rules use.
const WHATSAPP_ROLES: readonly AdapterRole[] = [
  { id: "community_member", label: "Community member", privileged: false },
  { id: "admin", label: "Community and group admin", privileged: true },
]

export const WHATSAPP_DEFAULT_OWNER_ROLE = "Board / Department Heads"
export const WHATSAPP_DEFAULT_PROTECTED_IDENTIFIERS = [
  "it@tum-blockchain.com",
] as const

export const WHATSAPP_PROVISIONING_NOTE =
  "WhatsApp has no official group-management API for Communities or member groups; complete onboarding invites and offboarding removals manually via WhatsApp group admin controls."

export interface WhatsAppAdapterOptions {
  ownerRole?: string
  protectedIdentifiers?: readonly string[]
  protectedRoles?: readonly string[]
  runbookUrl?: string
  bulkRevokeApprovalThreshold?: number
  requiresApproval?: (item: AccessDiffItem) => boolean
  listAccessFn?: ManualTaskAdapterConfig["listAccessFn"]
}

function extractWhatsAppGroups(metadata?: Record<string, unknown>): string[] {
  if (!metadata) {
    return []
  }

  const seen = new Set<string>()
  const groups: string[] = []

  const addGroup = (value: unknown) => {
    if (typeof value !== "string") {
      return
    }
    const trimmed = value.trim()
    if (!trimmed) {
      return
    }
    const key = trimmed.toLowerCase()
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    groups.push(trimmed)
  }

  if (Array.isArray(metadata.groups)) {
    for (const entry of metadata.groups) {
      addGroup(entry)
    }
  } else if (typeof metadata.groups === "string") {
    addGroup(metadata.groups)
  }

  if (groups.length === 0 && typeof metadata.department === "string") {
    const dept = metadata.department.trim()
    if (dept) {
      addGroup(`${dept} department group`)
    }
  }

  return groups
}

function buildWhatsAppChecklist(
  verb: "grant" | "revoke",
  item: AccessDiffItem,
  baseDetails: string | undefined,
): string {
  const groups = extractWhatsAppGroups(item.metadata)
  const groupsText =
    groups.length > 0
      ? `Target group(s): ${groups.join(", ")}.`
      : "Target group(s): TBC Community + member's relevant department WhatsApp group(s)."

  const checklist =
    verb === "grant"
      ? `Checklist: (1) Invite/approve ${item.identifier} in the TBC WhatsApp Community and Announcements group; (2) add them to their relevant department WhatsApp group(s); ${item.desiredRole?.trim().toLowerCase() === "admin" ? "(3) promote to Community/Group Admin where applicable. " : ""}${groupsText}`
      : `Offboarding removal checklist: (1) Remove ${item.identifier} from the TBC WhatsApp Community (removes them from Announcements); (2) verify and manually remove them from all department WhatsApp groups, project/event chats, and any Board/Admin groups. ${groupsText}`

  const prefix = baseDetails ? `${baseDetails} ` : ""
  return `${prefix}${checklist} Note: ${WHATSAPP_PROVISIONING_NOTE}`
}

/**
 * WhatsApp Community & Groups manual access provisioning adapter.
 *
 * Built on `createManualTaskAdapter` because WhatsApp provides no group-management API.
 * Queues tracked manual checklists for Board / Department Heads covering TBC Community
 * and department WhatsApp groups, with explicit offboarding removal steps.
 */
export function createWhatsAppAdapter(
  options: WhatsAppAdapterOptions = {},
): AccessAdapter {
  const baseAdapter = createManualTaskAdapter({
    id: WHATSAPP_ADAPTER_ID,
    displayName: WHATSAPP_DISPLAY_NAME,
    ownerRole: options.ownerRole ?? WHATSAPP_DEFAULT_OWNER_ROLE,
    identityKey: "email",
    roles: WHATSAPP_ROLES,
    ruleMetadataLists: ["groups"],
    protectedIdentifiers: options.protectedIdentifiers
      ? [...options.protectedIdentifiers]
      : [...WHATSAPP_DEFAULT_PROTECTED_IDENTIFIERS],
    protectedRoles: options.protectedRoles
      ? [...options.protectedRoles]
      : undefined,
    runbookUrl: options.runbookUrl,
    bulkRevokeApprovalThreshold: options.bulkRevokeApprovalThreshold,
    requiresApproval: options.requiresApproval,
    listAccessFn: options.listAccessFn,
  })

  const enrichResults = (
    verb: "grant" | "revoke",
    items: AccessDiffItem[],
    results: ProvisioningResult[],
  ): ProvisioningResult[] => {
    return results.map((result, index) => {
      const item = items[index]
      return {
        ...result,
        details: item
          ? buildWhatsAppChecklist(verb, item, result.details)
          : result.details,
      }
    })
  }

  return {
    id: baseAdapter.id,
    displayName: baseAdapter.displayName,
    mode: baseAdapter.mode,
    identityKey: baseAdapter.identityKey,
    requiredSecrets: baseAdapter.requiredSecrets,
    capabilities: baseAdapter.capabilities,
    roles: baseAdapter.roles,
    ruleMetadataLists: baseAdapter.ruleMetadataLists,
    listAccess: (ctx: AdapterContext) => baseAdapter.listAccess(ctx),
    dryRunDiff: (desired: DesiredEntitlement[], ctx: AdapterContext) =>
      baseAdapter.dryRunDiff(desired, ctx),
    grantAccess: async (
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> => {
      const results = await baseAdapter.grantAccess(items, ctx)
      return enrichResults("grant", items, results)
    },
    revokeAccess: async (
      items: AccessDiffItem[],
      ctx: AdapterContext,
    ): Promise<ProvisioningResult[]> => {
      const results = await baseAdapter.revokeAccess(items, ctx)
      return enrichResults("revoke", items, results)
    },
    healthCheck: async (
      ctx: AdapterContext,
    ): Promise<AdapterHealthCheckResult> => {
      const baseHealth = baseAdapter.healthCheck
        ? await baseAdapter.healthCheck(ctx)
        : { ok: true }
      return {
        ok: baseHealth.ok,
        details: baseHealth.details
          ? `${baseHealth.details}. ${WHATSAPP_PROVISIONING_NOTE}`
          : WHATSAPP_PROVISIONING_NOTE,
      }
    },
  }
}

export const whatsappAdapter: AccessAdapter = createWhatsAppAdapter()
