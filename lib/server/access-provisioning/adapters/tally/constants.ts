import 'server-only'


export const TALLY_SECRET_NAMES = {
  apiKey: "tally.api_key",
  workspaceId: "tally.workspace_id",
  organizationId: "tally.organization_id",
  protectedEmails: "tally.protected_emails",
} as const

export const TALLY_ENV_VARS = {
  apiKey: "TALLY_API_KEY",
  workspaceId: "TALLY_WORKSPACE_ID",
  organizationId: "TALLY_ORGANIZATION_ID",
  protectedEmails: "TALLY_PROTECTED_EMAILS",
} as const
