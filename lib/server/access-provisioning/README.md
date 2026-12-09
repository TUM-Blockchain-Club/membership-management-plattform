# Central Access Provisioning Engine

Plug-and-play core foundation for reconciling TBC membership entitlements against external tools (GitHub, Vercel, Supabase, Strapi, Mailgun, Plausible, Notion, Discord, Vaultwarden, and future platforms).

## Folder Layout

```text
lib/server/access-provisioning/
├── types.ts                    # Open slug-based AccessAdapter & diff contracts
├── diff.ts                     # Pure computeAccessDiff() engine (protected accounts, approvals, manual mode)
├── secrets.ts                  # Supabase Vault & in-memory SecretProvider + validation
├── registry.ts                 # createAdapterRegistry() with slug & duplicate checks
├── overview.ts                 # Read-only platform check behind the Access Overview page
├── index.ts                    # Barrel exports
├── README.md                   # This contributor guide
└── adapters/
    ├── index.ts                # defaultAdapterRegistry (1-line adapter registrations)
    ├── _template/index.ts      # Copy-paste starter adapter (not registered)
    └── manual-task/index.ts    # Reusable createManualTaskAdapter() factory + default manual-task adapter
```

Adding a new platform **never** requires editing `types.ts` or `diff.ts`.

## Add a New Tool Adapter in 4 Steps

1. **Create your adapter folder**: copy `adapters/_template/index.ts` to `adapters/<platform>/index.ts` using a lowercase slug (`^[a-z0-9][a-z0-9-]{1,63}$`, e.g. `vercel`, `github`, `strapi`).
   - For tools without write APIs (e.g. Plausible, Notion, Figma), reuse `createManualTaskAdapter({ id, displayName, ownerRole, runbookUrl, listAccessFn? })` instead of writing boilerplate.
2. **Implement the `AccessAdapter` interface**:
   - Implement `listAccess(ctx)`, `dryRunDiff(desired, ctx)` (delegating to `computeAccessDiff`), `grantAccess(items, ctx)`, `revokeAccess(items, ctx)`, and optional `healthCheck(ctx)`.
   - Always pass break-glass accounts (such as `it@tum-blockchain.com`) in `protectedIdentifiers` and `["owner"]` in `protectedRoles`.
   - Avoid `'server-only'` imports so Node tests and local CLI scripts can load your adapter directly.
   - Use standard extensionless relative imports (e.g. `../../diff`, `../../types`).
3. **Register in 1 line**: add `defaultAdapterRegistry.register(yourAdapter)` to `adapters/index.ts`.
4. **Add contract tests**: create `tests/access-provisioning/<platform>.test.mjs` and call `runAdapterContractTests(...)` from `tests/access-provisioning/contract.helper.mjs`.

## Secret Naming Conventions

- Secret names must match `^[a-z0-9][a-z0-9._-]{1,127}$` (e.g. `vercel.team.token`, `github.org.pat`, `strapi.admin.jwt`).
- Secrets are owned by club role accounts (never personal accounts) and stored in a **dedicated, isolated Access Provisioning Vault Supabase project** provisioned with `supabase/access_provisioning_secrets.sql` (`get_provisioning_secret`).
- Configure the isolated Vault connection via server-only `ACCESS_VAULT_SUPABASE_URL` and `ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`. `getAccessVaultAdminClient()` intentionally **never** falls back to the main membership database's `NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`.
- In **production** (`NODE_ENV=production` or `allowEnvFallback: false`), `createSupabaseVaultSecretProvider()` fails closed if the isolated Vault client is unconfigured or Vault RPC errors.
- In **non-production** local development, when Vault returns `null` or is unavailable, `createSupabaseVaultSecretProvider()` can fall back to the requirement's explicit `envVar` or `ACCESS_PROVISIONING_SECRET_<UPPER_SNAKE>` (e.g. `ACCESS_PROVISIONING_SECRET_VERCEL_TEAM_TOKEN`).

## Access Overview Page

`/access-overview` shows the differences per platform and changes nothing. Each platform has its own request to `GET /api/access-overview/<platform>`, so a slow or failing one does not hold up the others.

- `lib/server/accessOverview.ts` checks the caller (`can_manage_access_provisioning()`) before it opens the vault client. It reads credentials only from the vault, never from local variables.
- `overview.ts` calls only `dryRunDiff`, groups `manualTasks` by `metadata.originalAction`, and stops waiting after 30 seconds. It sends names, accounts, groups and roles to the browser, never metadata, external IDs or adapter error text.
- `GET /api/access-overview/connections` gives every platform a live status. "Connected" means the adapter's `healthCheck` succeeded just now; "Not finished" means credentials are missing from the vault. Health check details stay on the server.
- Checks run when someone opens the page or presses Refresh. There is no schedule yet.
- A new adapter must be added to `PLATFORMS` in `lib/accessOverview.ts` (a test enforces this). Put it in `CHECKED_PLATFORMS` once its access differences should be shown. If it returns an empty list without an optional secret, as Notion does, also treat that secret as needed in `hasCredentials`.

## New Joiner Funnel

`/joiners` onboards new joiners from a single Tally CSV export (re-uploadable to finish missing steps). It is visible and callable only by the active Head of IT, President, and Vice President (`can_manage_access_provisioning()`), checked before CSV parsing and before opening the vault.

- `lib/server/joiners/googleAccounts.ts` uses a dedicated account client requesting `admin.directory.user` (keeping `DEFAULT_GOOGLE_WORKSPACE_SCOPES` on the group client untouched), exposes no delete or suspend methods, marks created accounts with `tbc-joiner:<memberId>`, and only resets starting passwords while the mark matches and the account has never signed in.
- `lib/server/joiners/access.ts` evaluates stored rules for a single joiner, grants missing Google Groups (checking each group from the rules and routing missing groups like `research@` to the by-hand list) and Tally invites (all workspaces visible to the API key, or by-hand when disconnected), and puts Notion (`University Email`) and approval-gated items on the by-hand list. It never calls `revokeAccess`.
- Local browser verification without live services uses `DEV_AUTH_BYPASS=true` with `JOINER_FUNNEL_FAKE_SERVICES=true`, which is hard-disabled whenever `NODE_ENV=production` or `VERCEL_ENV=production`.

## Keep Internal Details Out of This Repository

This repository is public. Project IDs, account owners, partner or member emails, open access gaps and the Head of IT handover notes are kept outside it. Partner accounts that must keep Tally access are listed in the vault setting `tally.protected_emails`.

## Running Contract Tests & Local Dry-Run CLI

Run the access provisioning test suite:

```bash
pnpm test:access-provisioning
```

List registered adapters from the CLI:

```bash
node scripts/run-adapter-dry-run.mjs --list
```

Run a read-only dry-run diff for an adapter (never calls `grantAccess` or `revokeAccess`):

```bash
node scripts/run-adapter-dry-run.mjs --adapter=manual-task --desired=path/to/desired.json
```
