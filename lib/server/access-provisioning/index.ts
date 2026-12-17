import 'server-only'

export {
  ADAPTER_ID_PATTERN,
  isValidAdapterId,
  type AccessAdapter,
  type AccessDiff,
  type AccessDiffAction,
  type AccessDiffItem,
  type ActualAccessRecord,
  type ActualAccessStatus,
  type AdapterCapabilities,
  type AdapterContext,
  type AdapterHealthCheckResult,
  type AdapterId,
  type AdapterLogger,
  type AdapterMetadata,
  type AdapterMode,
  type AdapterRole,
  type DesiredEntitlement,
  type IdentityKey,
  type ProvisioningOutcome,
  type ProvisioningResult,
  type RuleMetadataListKey,
  type SecretProvider,
  type SecretRequirement,
  type UnmappedIdentity,
} from "./types"

export {
  DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD,
  computeAccessDiff,
  normalizeIdentifier,
  type ComputeAccessDiffOptions,
} from "./diff"

export {
  GITHUB_POLICY_BRAIN_REPOS,
  GITHUB_POLICY_MEMBERS_TEAM,
  GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
  GOOGLE_WORKSPACE_BOARD_GROUP,
  GOOGLE_WORKSPACE_DEPARTMENT_GROUPS,
  MANAGED_PLATFORM_IDS,
  NOTION_POLICY_BOARD_GROUP_ROLE,
  NOTION_POLICY_TEAMSPACE_MEMBER_ROLE,
  PROVISIONING_LEADERSHIP_ROLES,
  VERCEL_VAULTWARDEN_ROLE,
  canGrantPlatformAccess,
  canManageAccessProvisioning,
  canRevokePlatformAccess,
  evaluateAllPlatformEntitlements,
  evaluateDesiredEntitlements,
  isActivePolicyMember,
  isAdvisorMember,
  isBoardOrLeadershipRole,
  isLeadershipRole,
  resolveDepartmentGoogleGroups,
  resolveGovernanceRole,
  type EvaluateEntitlementsOptions,
  type ExplicitAccessGrant,
  type GitHubRepoGrant,
  type GovernanceRole,
  type ManagedPlatformId,
  type PolicyMember,
} from "./policy"

export {
  evaluateEntitlementsFromStoredRules,
  loadAccessProvisioningState,
  type AccessProvisioningState,
  type AccessRuleSubjectType,
  type EvaluateStoredRulesOptions,
  type StoredAccessGrant,
  type StoredAccessRule,
  type SupabaseRulesClient,
  type SupabaseRulesQueryBuilder,
  type SupabaseRulesQueryResult,
} from "./rulesStore"

export {
  MissingSecretError,
  SECRET_NAME_PATTERN,
  createInMemorySecretProvider,
  createSupabaseVaultSecretProvider,
  getAccessVaultAdminClient,
  isValidSecretName,
  secretNameToEnvVar,
  validateAdapterSecrets,
  type SecretValidationResult,
  type SupabaseRpcClient,
  type SupabaseRpcResult,
  type SupabaseVaultSecretProviderOptions,
} from "./secrets"

export { createAdapterRegistry, type AdapterRegistry } from "./registry"

export {
  createManualTaskAdapter,
  manualTaskAdapter,
  type ManualTaskAdapterConfig,
} from "./adapters/manual-task"

export {
  GITHUB_BRAIN_REPOS,
  GITHUB_MEMBERS_TEAM_SLUG,
  createGitHubAdapter,
  githubAdapter,
  type GitHubAdapterOptions,
} from "./adapters/github"

export {
  auditVercelSingleSeat,
  createVercelAdapter,
  vercelAdapter,
  type VercelAdapterOptions,
  type VercelSingleSeatAuditOptions,
  type VercelSingleSeatAuditResult,
} from "./adapters/vercel"

export {
  VaultwardenApiError,
  createVaultwardenAdapter,
  createVaultwardenCollectionAdapter,
  grantCollectionAccess,
  listCollectionMembers,
  listCollections,
  revokeCollectionAccess,
  vaultwardenAdapter,
  type VaultwardenAdapterOptions,
  type VaultwardenCollectionAdapterConfig,
  type VaultwardenCollectionAssignment,
} from "./adapters/vaultwarden"

export {
  createSupabaseAdapter,
  supabaseAdapter,
  type SupabaseAdapterOptions,
} from "./adapters/supabase"

export {
  createMailgunAdapter,
  mailgunAdapter,
  type MailgunAdapterOptions,
} from "./adapters/mailgun"

export {
  createPlausibleAdapter,
  plausibleAdapter,
  type PlausibleAdapterOptions,
} from "./adapters/plausible"

export {
  GoogleWorkspaceApiError,
  createGoogleWorkspaceAdapter,
  createGoogleWorkspaceClient,
  formatGroupMembershipId,
  googleWorkspaceAdapter,
  parseGroupMembershipId,
  type GoogleWorkspaceAdapterOptions,
} from "./adapters/google-workspace"

export {
  TallyApiError,
  createTallyAdapter,
  tallyAdapter,
  type TallyAdapterOptions,
} from "./adapters/tally"

export {
  NOTION_BOARD_GROUP_ROLE,
  NOTION_TEAMSPACE_MEMBER_ROLE,
  createNotionAdapter,
  notionAdapter,
  type NotionAdapterOptions,
} from "./adapters/notion"

export {
  createWhatsAppAdapter,
  whatsappAdapter,
  type WhatsAppAdapterOptions,
} from "./adapters/whatsapp"

export {
  createGhostAdapter,
  ghostAdapter,
  type GhostAdapterOptions,
} from "./adapters/ghost"

export {
  createPitchAdapter,
  pitchAdapter,
  type PitchAdapterOptions,
} from "./adapters/pitch"

export {
  ACCESS_MANAGEMENT_ADAPTER_ID,
  ACCESS_MANAGEMENT_MANAGER_ROLE,
  ACCESS_MANAGEMENT_SEATS,
  accessManagementAdapter,
  createAccessManagementAdapter,
} from "./adapters/access-management"

export { defaultAdapterRegistry } from "./adapters"
