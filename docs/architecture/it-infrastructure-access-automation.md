# IT Infrastructure Access Automation & Key Management Architecture

This document defines the architecture and finalized governance policies for automating access provisioning, offboarding, and secret management across TUM Blockchain Club (TBC) IT infrastructure services, using the Next.js + Supabase Membership Management Platform as the single source of truth.

---

## 1. Overview & Governance Model

### 1.1 Existing In-App Scoped Administration

Within the Membership Management Platform, internal feature permissions are centralized in `public.admin_assignments` and `public.admin_access_audit` (see [admin-access.md](../../docs/architecture/admin-access.md) and [schema.md](../../docs/database/schema.md)):

- Board Members (`members_main.Role = 'Board Member'`) inherit in-app administrative controls automatically via `canManageBoardTools` in [lib/member-permissions.ts](../../lib/member-permissions.ts).
- Delegated internal scopes (`coffee_chats`, `nfts`, `newsletter`) are mutated atomically through the `set_admin_access` security-definer RPC.
- `public.members_main` serves as the canonical identity and status directory (`id`, `"TBC Email"`, `"GitHub"`, `Role`, `Status`, `Department`).

### 1.2 External IT Infrastructure Scope

External IT infrastructure platforms (**GitHub Organization**, **Vercel (via Vaultwarden Shared Seat)**, **Vaultwarden**, **Supabase**, **Strapi**, **Mailgun**, and **Plausible**) cannot enforce Supabase RLS directly. Instead, the **Central Access Provisioning Engine** under `lib/server/access-provisioning/` bridges `public.members_main` and explicit grants to each service via a plug-and-play `AccessAdapter` contract.

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                    Membership Platform (Single Source of Truth)              │
│                                                                              │
│  public.members_main (Status, Role, Department, "TBC Email", "GitHub", ...)  │
│  + Explicit Access Grants (memberId, platformId, role, metadata)             │
│  + TBC Policy Engine (lib/server/access-provisioning/policy.ts)              │
└───────────────────────────────────────┬──────────────────────────────────────┘
                                        │ 1. evaluateDesiredEntitlements()
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                       Central Provisioning Engine                            │
│  - Default access = NONE; Active-only (Passive/Left/Kicked out -> 0 access)  │
│  - Provisioning authority: Active Head of IT, President, Vice President      │
│  - Fetches credentials strictly from isolated Vault (`tbc-access-vault`)     │
│  - Runs adapter.dryRunDiff() -> adapter.grantAccess() / revokeAccess()       │
│  - Protects break-glass accounts (`it@tum-blockchain.com`, `owner`)          │
└────┬──────────┬──────────────┬──────────┬──────────┬──────────┬──────────┬───┘
     │          │              │          │          │          │          │
     ▼          ▼              ▼          ▼          ▼          ▼          ▼
 [GitHub]  [Vercel] ───► [Vaultwarden] [Supabase] [Strapi]  [Mailgun] [Plausible]
 (GitHub   (Vaultwarden   (Bitwarden    (Mgmt API) (Admin    (Hybrid   (Manual
  App)      Collection)    Public API)              API)      Audit)    Task)
```

### 1.3 Finalized TBC Governance & Policy Rules

Encoded in [policy.ts](../../lib/server/access-provisioning/policy.ts):

1. **Provisioning Authority (`canManageAccessProvisioning`)**:
   - Active **Head of IT**, **President**, and **Vice President** have full access to infrastructure platforms (except Mailgun's Head-of-IT-only default) and can grant/revoke access for other members across **all** platforms (including Mailgun).
2. **Default Access = NONE Across All Platforms**:
   - No regular member or non-leadership Board Member receives automatic access to `github`, `vercel`, `vaultwarden`, `supabase`, `strapi`, `mailgun`, or `plausible` without an explicit grant.
   - Any member whose `Status` is not `Active` (`Passive`, `Left`, `Kicked out`, `Alumni`, `Honorary`, `Advisor`) **always** evaluates to zero entitlements—even if a stale explicit grant exists.
3. **Dry-Run Diff & Safety Guardrails (`computeAccessDiff`)**:
   - Before any mutation, every adapter executes `dryRunDiff(desired, ctx)` against live `listAccess(ctx)` state, producing `{ toGrant, toRevoke, toUpdate, manualTasks, unchangedCount, unmappedIdentities, protectedSkipped }`.
   - Break-glass identifiers (`it@tum-blockchain.com`) and owner roles (`owner`, `Owner`, `Super Admin`, `admin`) are protected from automatic revocation.
   - Bulk revocations exceeding `DEFAULT_BULK_REVOKE_APPROVAL_THRESHOLD` (`5`) and high-privilege role grants automatically set `requiresApproval: true`.
   - Members missing required platform handles (e.g. missing `GitHub` username) are surfaced in `unmappedIdentities` rather than silently failing.

### 1.4 Standard Plug-and-Play Adapter Contract

Implemented in [types.ts](../../lib/server/access-provisioning/types.ts) with an open slug-validated `AdapterId` (`/^[a-z0-9][a-z0-9-]{1,63}$/`) so adding future tools (Discord, Notion, United Domains, etc.) requires zero edits to `types.ts` or `diff.ts`:

```ts
export type AdapterId = string // validated against /^[a-z0-9][a-z0-9-]{1,63}$/
export type AdapterMode = "automated" | "hybrid" | "manual"
export type IdentityKey = "email" | "externalHandle"

export interface AccessAdapter {
  readonly id: AdapterId
  readonly displayName: string
  readonly mode: AdapterMode
  readonly identityKey: IdentityKey
  readonly requiredSecrets: readonly SecretRequirement[]
  readonly capabilities: AdapterCapabilities
  listAccess(ctx: AdapterContext): Promise<ActualAccessRecord[]>
  dryRunDiff(desired: DesiredEntitlement[], ctx: AdapterContext): Promise<AccessDiff>
  grantAccess(items: AccessDiffItem[], ctx: AdapterContext): Promise<ProvisioningResult[]>
  revokeAccess(items: AccessDiffItem[], ctx: AdapterContext): Promise<ProvisioningResult[]>
  healthCheck?(ctx: AdapterContext): Promise<AdapterHealthCheckResult>
}
```

Adapters register in 1 line inside [adapters/index.ts](../../lib/server/access-provisioning/adapters/index.ts), are verified via the shared contract harness in [contract.helper.mjs](../../tests/access-provisioning/contract.helper.mjs), and can be dry-run locally with `node scripts/run-adapter-dry-run.mjs --list`.

---

## 2. Central Engine Key Management Architecture (Isolated Vault)

### 2.1 Token & Secret Ownership Policy

All integration credentials, API tokens, OAuth/GitHub Apps, and service accounts **must be owned by club role accounts** (primarily `it@tum-blockchain.com`), **never personal member accounts**.

- **Why**: On Vercel, Supabase, and Mailgun, user-owned tokens break (`401`/`403`) the moment a former Head of IT is offboarded.
- **Rule**: No personal `sbp_` PAT, personal Vercel token, or personal GitHub PAT may ever be stored in production environment variables or the Vault.

### 2.2 Dedicated Isolated Vault Supabase Project (`tbc-access-vault`)

Adapter credentials are isolated from the main membership database in a **dedicated Supabase project**:

- **Live Vault Project**: `tbc-access-vault`
- **Standalone Schema**: [supabase/access_provisioning_secrets.sql](../../supabase/access_provisioning_secrets.sql) (zero dependency on `members_main`, `admin_access.sql`, or `can_manage_admin_access()`).

| Layer | Mechanism | What Lives Here | Why |
| --- | --- | --- | --- |
| **Bootstrap Secrets** | Vercel Environment Variables (`sensitive` / `encrypted`) | `ACCESS_VAULT_SUPABASE_URL`, `ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`, plus main-app `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET` | Required before connecting to either Supabase project. Separating `ACCESS_VAULT_*` guarantees complete blast-radius isolation from the main membership DB. |
| **Adapter Credentials** | **Isolated Supabase Vault** (`tbc-access-vault` / `vault.secrets`) | GitHub App ID / Installation ID / Private Key / Org, Vaultwarden Base URL / Client ID / Client Secret / Vercel Collection ID, optional Vercel Team Audit Token & Team ID, Supabase `sbp_` PAT & Org Slug, Strapi Base URL & v5 Admin Token (or v4 credentials), Mailgun API Key & Region | Encrypted at rest via `pgsodium` using an internal server-managed master key never exposed to SQL. Supports **in-place secret rotation** via `upsert_provisioning_secret()` without redeploying Vercel. |

### 2.3 Access Boundaries (Strict `service_role`-Only Isolation)

1. **Zero Browser Access on Vault Project**: On `tbc-access-vault`, `public.access_provisioning_secret_audit` has RLS enabled with `REVOKE ALL` from `public, anon, authenticated, service_role` and `GRANT SELECT` **exclusively** to `service_role`. All 4 `SECURITY DEFINER` (`SET search_path = ''`) RPCs (`get_provisioning_secret`, `upsert_provisioning_secret`, `list_provisioning_secret_names`, `delete_provisioning_secret`) are executable **only** by `service_role`.
2. **Isolated Application Client**: [secrets.ts](../../lib/server/access-provisioning/secrets.ts) exposes `getAccessVaultAdminClient()`, which reads **strictly** `ACCESS_VAULT_SUPABASE_URL` and `ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY` and **never** falls back to `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`.
3. **Production Fail-Closed**: In production (`NODE_ENV=production` or `allowEnvFallback: false`), `createSupabaseVaultSecretProvider()` fails closed if the isolated Vault client is unconfigured or the RPC errors. Non-production local development may fall back to explicit `envVar` or `ACCESS_PROVISIONING_SECRET_<UPPER_SNAKE>`.
4. **Caller Authorization**: Any interactive Next.js API route triggering provisioning or viewing Vault metadata/audit logs must first authenticate the user against the main membership DB and enforce `canManageAccessProvisioning()` (Active Head of IT, President, or Vice President) before calling the isolated Vault client.

### 2.4 Rotation & Handover Procedures

- **In-Place Rotation**: Call `upsert_provisioning_secret(p_name, p_secret, p_description)` on `tbc-access-vault`; every upsert/delete appends to `public.access_provisioning_secret_audit` without ever logging secret values.
- **Short-Lived Runtime Tokens**: GitHub App (1-hour installation access tokens minted from RS256 App JWT), Vaultwarden (OAuth2 `client_credentials` bearer token), and Strapi v4 (ephemeral Admin JWT) avoid storing static bearer tokens where possible.
- **Board Handover Checklist**: Transfer Vaultwarden `admin` / break-glass ownership, rotate `it@tum-blockchain.com` credentials and long-lived Vault secrets, and run `dryRunDiff` across all adapters to verify health.

---

## 3. Platform-by-Platform Architecture & Finalized TBC Policies

### 3.1 GitHub Organization (`TUM-Blockchain-Club`)

#### Finalized TBC Access Policy
- **Base Permission**: `No permission` (default access for any member is zero access to the org).
- **Head of IT, President, Vice President**: `admin` role in the org (full access) + authority to grant/revoke others.
- **Standard Granted Members (`members` team)**: Explicitly granted active members receive org `member` role (`PUT /orgs/{org}/memberships/{username}`) **and** are automatically added to the **`members` team** (`PUT /orgs/{org}/teams/members/memberships/{username}`), granting `write` access to existing club repositories (`membership platform`, `website`, `c26-website`, `Web3 Talents`, `certificates`, `Club-Documentation`).
- **Central Brain Repos (`plugin`, `board`, `brain`)**: Standard org members have **no access** to Central Brain repositories unless explicitly invited per repo:
  - `board`: Board members invited per repo (plus designated maintainer).
  - `brain`: Brain users are invited as **outside collaborators** per repo (`targetRole: 'outside_collaborator'`, `PUT /repos/{org}/brain/collaborators/{username}`) — they are **never** added to the GitHub org or `members` team, and are never wiped during org-member offboarding unless explicitly revoked.
  - `plugin`: Maintainer / explicit per-repo collaborator invites.
- **Identity Mapping**: Members provide their GitHub handle on the membership platform (`members_main."GitHub"`, validated via `extractGitHubUsername` in `lib/memberSocials.ts`). Granted members without a GitHub handle are cleanly flagged in `unmappedIdentities`.

#### API & Adapter Design (`adapters/github/`)
- **Decision**: **Automated GitHub App Adapter** (`id: 'github'`, `mode: 'automated'`, `identityKey: 'externalHandle'`).
- **Auth**: Org-owned GitHub App (`github.app_id`, `github.app_installation_id`, `github.app_private_key`, `github.org`). Signs a 9-minute RS256 JWT via Node `node:crypto` and exchanges it for a 1-hour installation token (`POST /app/installations/{installationId}/access_tokens`).
- **Endpoints**:
  - Read: `GET /orgs/{org}/members`, `GET /orgs/{org}/members?role=admin`, `GET /orgs/{org}/invitations`, `GET /orgs/{org}/teams/{slug}/members`, `GET /orgs/{org}/outside_collaborators`
  - Write: `PUT /orgs/{org}/memberships/{username}`, `PUT /orgs/{org}/teams/{slug}/memberships/{username}`, `PUT /repos/{org}/{repo}/collaborators/{username}`, `DELETE /orgs/{org}/memberships/{username}`, `DELETE /repos/{org}/{repo}/collaborators/{username}`
- **Guardrails**: Protects `admin` role (`protectedRoles: ['admin']`) and requires approval for admin grants/updates/revokes. Note: removing an org member deletes their personal private forks of private org repos (restorable within 3 months).

---

### 3.2 Vercel (Backed by Vaultwarden Shared Pro Seat)

#### Finalized TBC Access Policy
- **1-Seat Pro Architecture**: TBC holds **only 1 Vercel Pro seat** (`it@tum-blockchain.com`). The login credentials live inside a dedicated **Vercel collection in Vaultwarden**.
- **Direct Vaultwarden Association**: Granting Vercel access to Head of IT, President, Vice President, or an explicitly granted active member assigns `targetRole: 'vaultwarden_collection_member'`, which grants them access to the **Vercel collection in Vaultwarden** (`vaultwarden.vercel_collection_id`). Revoking removes **only** the Vercel collection from their Vaultwarden account while preserving all their other collections.
- **No Paid Seat Expansion**: The adapter **never** calls `POST /v2/teams/{teamId}/members` to buy additional `$20/mo` Vercel seats. Contributors deploy via GitHub Actions CI.
- **Optional 1-Seat Drift Audit**: `auditVercelSingleSeat(ctx)` optionally calls `GET https://api.vercel.com/v3/teams/{teamId}/members` (using optional `vercel.api_token` + `vercel.team_id`) to confirm only `it@tum-blockchain.com` holds a Vercel team seat and alert if any unauthorized extra seat (e.g. from Auto-Approval) appears.

#### Adapter Design (`adapters/vercel/`)
- **Decision**: **Automated Vaultwarden-Delegated Adapter** (`id: 'vercel'`, `mode: 'automated'`, `identityKey: 'email'`).
- **Required Secrets**: `vaultwarden.base_url`, `vaultwarden.client_id`, `vaultwarden.client_secret`, `vaultwarden.vercel_collection_id` (plus optional `vercel.api_token` and `vercel.team_id` for read-only 1-seat drift audits).

---

### 3.3 Vaultwarden (Role-Scoped Collections)

#### Finalized TBC Access Policy
- **Default Access = NONE**: Only active leadership and explicitly granted members hold Vaultwarden organization accounts.
- **Head of IT, President, Vice President**: `admin` role.
- **Explicitly Granted Active Members**: `user` role scoped strictly to their assigned `metadata.collections[]` (including shared-account collections such as `vercel`).
- **Protection**: `it@tum-blockchain.com` and `owner` role are always protected from automated revocation.

#### API & Adapter Design (`adapters/vaultwarden/`)
- **Decision**: **Automated Native Vaultwarden API Adapter** (`id: 'vaultwarden'`, `mode: 'automated'`, `identityKey: 'email'`), with automatic fallback compatibility for Bitwarden Enterprise's Organization Public API.
- **Auth**:
  - **Upstream `dani-garcia/vaultwarden` (recommended)**: Personal API Key owned by the club role account (`it@tum-blockchain.com`) using `vaultwarden.base_url`, `vaultwarden.client_id` (`user.<user-uuid>`), `vaultwarden.client_secret`, and optional `vaultwarden.organization_id` (auto-discovered from `GET /api/accounts/profile` on single-organization instances). Exchanges `POST {baseUrl}/identity/connect/token` with `grant_type=client_credentials&scope=api` and a deterministic `deviceIdentifier` (no Master Password is ever stored or required).
  - **Bitwarden Organization Public API (compatible)**: When `vaultwarden.client_id` starts with `organization.`, uses `scope=api.organization` and `/public/members` + `/public/collections`.
- **Native Vaultwarden Endpoints**:
  - `GET /api/organizations/{orgId}/users?includeCollections=true`, `GET /api/organizations/{orgId}/collections`
  - `POST /api/organizations/{orgId}/users/invite` (invite with initial role & `collections[]`)
  - `PUT /api/organizations/{orgId}/users/{id}` (update role/collections while preserving unrelated collections & groups)
  - `DELETE /api/organizations/{orgId}/users/{id}` (org removal)
- **Reusable Shared-Account Factory**: Exports `createVaultwardenCollectionAdapter(config)` alongside `listCollectionMembers`, `grantCollectionAccess`, and `revokeCollectionAccess`, enabling any shared-account service stored in Vaultwarden (Vercel today, United Domains or future tools tomorrow) to be automated in a few lines without clobbering a member's other collections.

---

### 3.4 Supabase

#### Finalized TBC Access Policy
- **`it@tum-blockchain.com` is Organization Owner** (always protected; never revoked). Unlimited org members on TBC's plan.
- **Head of IT, President, Vice President**: `Administrator`.
- **Explicitly Granted Active Members**: `Developer` by default (or explicit grant role).
- **Approval Gate**: Grants/updates to `Owner` or `Administrator` set `requiresApproval: true`.

#### API & Adapter Design (`adapters/supabase/`)
- **Decision**: **Hybrid Management API Adapter** (`id: 'supabase'`, `mode: 'hybrid'`, `identityKey: 'email'`). Member listing and removal use the API. Invitations and role changes need a Team or Enterprise plan; on `HTTP 402` the adapter returns a manual task for Head of IT.
- **Auth**: Role-owned scoped `sbp_` PAT (`supabase.management_pat`) + `supabase.org_slug`.
- **Endpoints** (`https://api.supabase.com`): `GET /v1/organizations/{slug}/members`, `POST /v2/organizations/{slug}/members/invitations`, `PATCH /v2/organizations/{slug}/members/{userId}/roles`, `DELETE /v2/organizations/{slug}/members/{userId}`. (The `supabase` CLI has no org-member management commands.)

---

### 3.5 Strapi

#### Finalized TBC Access Policy
- **Flat Content Access (No Segmentation)**: Every granted Strapi user has uniform access across all content databases—there is no per-collection RBAC segmentation.
- **Head of IT, President, Vice President**: `Super Admin` (protected + approval-gated).
- **Explicitly Granted Active Members**: Uniform flat `Editor` role (all content databases).
- **Safe Deactivation Only**: Revocation **always** calls `PUT /admin/users/:id` with `{ isActive: false }` rather than `DELETE`, preserving `createdBy`/`updatedBy` authorship history on content entries and enabling clean reactivation.

#### API & Adapter Design (`adapters/strapi/`)
- **Decision**: **Automated Admin API Adapter** (`id: 'strapi'`, `mode: 'automated'`, `identityKey: 'email'`).
- **Auth**: Prefers Strapi v5 Admin Token (`strapi.admin_token`) with automatic fallback to Strapi v4 `POST /admin/login` JWT (`strapi.admin_email` + `strapi.admin_password`) against `strapi.base_url`. (Content API Tokens are rejected on `/admin/*`.)
- **Endpoints**: `GET /admin/roles`, `GET /admin/users`, `POST /admin/users`, `PUT /admin/users/:id`.

---

### 3.6 Mailgun (EU Account Users)

#### Finalized TBC Access Policy
- **Head of IT Only by Default**: **Only** the active Head of IT receives automatic default Mailgun access (`admin`).
- **Delegated Grant Authority**: President and Vice President do **not** receive automatic Mailgun access unless explicitly granted, **yet** Head of IT, President, and Vice President all have authority (`canGrantPlatformAccess(actor, 'mailgun') === true`) to grant/revoke Mailgun access for others.
- **Explicitly Granted Active Members**: `developer` by default (or explicit grant role). Regular newsletter senders remain inside the platform's guarded `/newsletter` tab without Mailgun dashboard accounts.

#### API & Adapter Design (`adapters/mailgun/`)
- **Decision**: **Hybrid Adapter — Automated Drift Audit + Manual Task Queue** (`id: 'mailgun'`, `mode: 'hybrid'`, `identityKey: 'email'`).
- **EU Pinning**: Defaults to `https://api.eu.mailgun.net` (`mailgun.region = 'eu'`, HTTP Basic Auth with `mailgun.api_key`).
- **Behavior**: `listAccess()` and `dryRunDiff()` run automatically via paginated `GET /v5/users` (and `healthCheck()` via `GET /v5/users/me`), protecting `it@tum-blockchain.com`. Because Mailgun's public REST API does not expose `POST`/`DELETE /v5/users`, `grantAccess()` / `revokeAccess()` queue tracked `manual_task` items with Control Panel instructions and prompt a post-change drift re-audit.

---

### 3.7 Plausible Analytics (Self-Hosted CE)

#### Finalized TBC Access Policy
- Self-hosted Plausible CE on Carle (`https://plausible.rbg.tum-blockchain.com`) runs with `DISABLE_REGISTRATION=invite_only` and lacks Enterprise `/api/v1/sites/guests` HTTP provisioning APIs.
- **Head of IT, President, Vice President**: `admin`.
- **Explicitly Granted Active Members**: `viewer` by default (or explicit grant role).

#### Adapter Design (`adapters/plausible/`)
- **Decision**: **Manual Task Adapter** (`id: 'plausible'`, `mode: 'manual'`, `identityKey: 'email'`), built on the reusable `createManualTaskAdapter` factory (owner: `Head of IT (Carle Server)`, protecting `it@tum-blockchain.com`).

---

## 4. Summary Matrix & Implementation Status

### 4.1 Platform Comparison Matrix

| Platform | Adapter ID | Mode | Default Leadership Access | Default Explicit Member Role | Auth / Secret Boundary | Key Guardrail |
| --- | --- | --- | --- | --- | --- | --- |
| **GitHub Organization** | `github` | Automated | Head of IT, President, VP (`admin`) | `member` + `members` team (no brain repos); Brain users -> `outside_collaborator` | Org GitHub App (RS256 JWT -> 1-hr token) | Protects `admin`; outside collaborators isolated from org wipe; requires `members_main."GitHub"` |
| **Vercel (Shared Seat)** | `vercel` | Automated (Vaultwarden) | Head of IT, President, VP (`vaultwarden_collection_member`) | `vaultwarden_collection_member` (Vercel collection) | Vaultwarden Public API + optional Vercel read-only audit token | 1 Pro seat (`it@`); NEVER invites `$20/mo` seats; optional 1-seat drift audit |
| **Vaultwarden** | `vaultwarden` | Automated | Head of IT, President, VP (`admin`) | `user` + granted `collections[]` | Organization Public API (`client_credentials`) | Protects `owner` & `it@`; collection updates preserve unrelated collections |
| **Supabase** | `supabase` | Hybrid | Head of IT, President, VP (`Administrator`) | `Developer` | Scoped `sbp_` PAT (`it@`) in isolated Vault | Protects `Owner` (`it@`); approval gate for `Owner`/`Administrator` |
| **Strapi** | `strapi` | Automated | Head of IT, President, VP (`Super Admin`) | `Editor` (flat all-content access) | v5 Admin Token or v4 Admin JWT | Safe deactivation ONLY (`isActive: false`); protects `Super Admin` |
| **Mailgun** | `mailgun` | Hybrid (Audit + Manual) | **Head of IT only** (`admin`); Pres/VP can still grant | `developer` | `MAILGUN_API_KEY` (Basic Auth, `api.eu.mailgun.net`) | Automated `/v5/users` drift detection + tracked Control Panel tasks |
| **Plausible CE** | `plausible` | Manual Task | Head of IT, President, VP (`admin`) | `viewer` | Carle superadmin (`it@`) in Vaultwarden | `DISABLE_REGISTRATION=invite_only`; tracked manual checklist |

### 4.2 Implementation Status & Next Steps

1. **Completed — Core Engine, Isolated Vault, Policy Engine, & All Adapters**:
   - Plug-and-play core (`types.ts`, `diff.ts`, `secrets.ts`, `registry.ts`, `policy.ts`, `adapters/manual-task`, `adapters/_template`).
   - Standalone Vault SQL migration (`supabase/access_provisioning_secrets.sql`) deployed on isolated project `tbc-access-vault` with strict `ACCESS_VAULT_SUPABASE_*` isolation.
   - All 7 platform adapters (`github`, `vercel`, `vaultwarden`, `supabase`, `strapi`, `mailgun`, `plausible`) + `manual-task`, contract test harness (`tests/access-provisioning/`), and read-only CLI (`scripts/run-adapter-dry-run.mjs`).
   - Member `GitHub` handle column (`supabase/members_github_username.sql`), profile editor, and membership card links.
2. **Next — Database Persistence & Admin Dashboard UI**:
   - Add main-DB tables for explicit access grants (`access_provisioning_grants`), manual task tracking, and append-only provisioning execution audit logs.
   - Done: the read-only Platform Access section of `/access-overview` shows the differences per platform. See "Access Management Page" in `lib/server/access-provisioning/README.md`.
   - Expose server-only Next.js API routes and a guarded dashboard tab restricted by `canManageAccessProvisioning()` for interactive `dryRunDiff`, approval-gated execution, and scheduled `CRON_SECRET` drift reconciliation.
