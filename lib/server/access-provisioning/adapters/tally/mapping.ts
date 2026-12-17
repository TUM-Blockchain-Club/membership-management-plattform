import 'server-only'
import { TALLY_SECRET_NAMES } from './constants'

export const USER_EXTERNAL_ID_PREFIX = "user:"
export const INVITE_EXTERNAL_ID_PREFIX = "invite:"

export function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const val of values) {
    const trimmed = val.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

export function parseTallyWorkspaceIds(raw: string): string[] {
  const trimmed = raw.trim()
  if (!trimmed) {
    return []
  }

  if (trimmed.startsWith("[")) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch (err) {
      throw new Error(
        `Invalid ${TALLY_SECRET_NAMES.workspaceId} JSON array: ${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    }
    if (!Array.isArray(parsed)) {
      throw new Error(
        `${TALLY_SECRET_NAMES.workspaceId} must be a workspace ID string, comma-separated list, or JSON array.`,
      )
    }
    return dedupeStrings(
      parsed.filter((entry): entry is string => typeof entry === "string"),
    )
  }

  return dedupeStrings(trimmed.split(/[,;]/))
}

export function extractItemWorkspaceIds(metadata?: Record<string, unknown>): string[] {
  if (!metadata) {
    return []
  }
  if (Array.isArray(metadata.workspaceIds)) {
    const ids = dedupeStrings(
      metadata.workspaceIds.filter(
        (entry): entry is string => typeof entry === "string",
      ),
    )
    if (ids.length > 0) {
      return ids
    }
  }
  if (
    typeof metadata.workspaceId === "string" &&
    metadata.workspaceId.trim()
  ) {
    return parseTallyWorkspaceIds(metadata.workspaceId)
  }
  return []
}

export function parseExternalIdTarget(
  externalId?: string,
): { kind: "user" | "invite"; id: string } | null {
  if (typeof externalId !== "string") {
    return null
  }
  const trimmed = externalId.trim()
  if (trimmed.startsWith(USER_EXTERNAL_ID_PREFIX)) {
    const id = trimmed.slice(USER_EXTERNAL_ID_PREFIX.length).trim()
    return id ? { kind: "user", id } : null
  }
  if (trimmed.startsWith(INVITE_EXTERNAL_ID_PREFIX)) {
    const id = trimmed.slice(INVITE_EXTERNAL_ID_PREFIX.length).trim()
    return id ? { kind: "invite", id } : null
  }
  return null
}
