# Access rulebook editor (Rules tab)

The **Rules** tab on `/access-overview` edits `access_provisioning_rules`: which role each group of members
should have on each platform. It changes only the stored rules. Nothing is sent to a platform; the
Platform access tab then shows the difference between the rules and each platform.

It adds no tables or migrations. The role list lives in TypeScript, and every write goes through the
existing `upsert_access_provisioning_rule` RPC, which versions the rule and writes the audit row.

## Pieces

| Piece | File |
| --- | --- |
| Role catalog per platform | `roles` (and `ruleMetadataLists`) on each adapter in `lib/server/access-provisioning/adapters/*` |
| Shared types and wording | `lib/accessRules.ts` |
| Rows, validation, metadata merge, preview | `lib/server/access-provisioning/rulebook.ts` (pure, unit-tested) |
| Data access and the RPC call | `lib/server/accessRules.ts` |
| API | `app/api/access-rules/route.ts` (GET, PUT), `app/api/access-rules/preview/route.ts` (POST) |
| UI | `app/dashboard/tabs/access-overview/rules/` |
| Tests | `tests/access-provisioning/{role-catalog,rulebook,access-rules-api}.test.mjs` |

## Permissions

All three routes use the Platform Access permission (`requireAccessOverviewSession()` →
`can_manage_access_provisioning()`), the same check as the Platform access cards, and the tab follows the
same `showPlatformAccess` flag. Admin access keeps its own board permission; neither opens the other.
Responses are `Cache-Control: private, no-store`. Errors are logged with the action, error name, table and
code only, never member data.

`GET` reads `members_main` without names: rows carry only counts of active members and advisors. The
preview reads names because it lists the affected members, and returns them only to managers.

## Role catalog

Each adapter declares `roles: { id, label, privileged }[]`. The `id` is the exact `target_role` text the
rules store (for example `MEMBER` for Google Workspace, `Read-only` for Supabase). The PUT route accepts only
these ids, case-sensitively; `null` means no role. `role-catalog.test.mjs` keeps a copy of every seeded
rule and fails when a seeded role is missing from its platform's catalog.

| Platform | Roles (admin-level in bold) | Lists the editor edits |
| --- | --- | --- |
| GitHub | `member`, `outside_collaborator`, **`admin`** ("admin / owner (removal is manual)") | teams |
| Google Workspace | `MEMBER`, **`MANAGER`** | groups |
| Tally | `member`, **`admin`** ("admin (set by hand in Tally — automation grants member only)") | |
| Vaultwarden | `user`, **`manager`**, **`admin`** | collections |
| Vercel | `vaultwarden_collection_member`, `read_only`, **`manage`** | |
| Supabase | `Read-only`, `Developer`, **`Administrator`** | |
| Mailgun | `basic`, `support`, **`billing`**, **`developer`**, **`admin`** | |
| Notion | `teamspace_member`, **`board_group`** | teamspaces |
| Plausible | `viewer`, `editor`, **`admin`** | |
| Ghost | `contributor`, `author`, `editor`, **`admin`** | |
| WhatsApp | `community_member`, **`admin`** | groups |
| Pitch | `member`, **`admin`** | |

Admin-level means the role can manage other people's access, API keys, billing or every teamspace; the
editor warns before saving one. Mailgun `developer` and `billing`, Vaultwarden `manager` and Notion
`board_group` count as admin-level for that reason.

Owner-level roles (Google group `OWNER`, Supabase `Owner`, Vaultwarden `owner` and `custom`, Ghost and
Plausible owners) are left out on purpose: the engine could grant them but must never revoke them.
GitHub `admin` is the exception: it is the organisation owner role and a protected role in the GitHub
adapter, but the seeded rules give it to leadership, so it stays in the catalog. A rule can grant it;
taking it away again is a manual step, as its label says. Tally `admin` is listed for the same reason, but
the Tally adapter grants `member` only, so an admin is made by hand in Tally.

Manual platforms (Ghost, Plausible, WhatsApp, Pitch) have no API to check roles against. Ghost and
Plausible list their staff and site roles; WhatsApp and Pitch list the roles the rules use.

## Matrix rows and precedence

Rows: **Everyone active** (`default` `*`), then the governance roles in a fixed order (`head_of_it`,
`president`, `vice_president`, `board_member`), then departments: the distinct `Department` tokens in
`members_main` (split on `,` `;` `/`, matched case-insensitively) plus every department that already has a
rule. A rule's spelling wins over a member's.

`President` and `Vice President` appear in the `Department` column as leadership positions and resolve to
governance roles, so they are not department rows unless a department rule already exists for them.

Precedence is the evaluator's: leadership → personal grant → department → everyone. A rule with no role
(`null`) is shown as **Not set**, not "No access": like a disabled rule, it gives nothing and lets the
next rule apply, so it never blocks access. The legend tooltip and the editor say so. The review list still
says "No access" for a member who ends up with no access at all, because that is the member's state.
Personal-grant rules (`explicit_grant`) are not edited in the matrix. Rules of platforms that are no longer
registered (Strapi) are not shown.

## Saving

1. The editor sends the full proposed rule: role, enabled, `allowAdvisors` (departments and everyone only)
   and the lists the adapter reads (`groups`, `teams`, `collections`, `teamspaces`). Other metadata keys
   are shown read-only and kept as stored.
2. **Review change** calls the preview. It evaluates every member twice in memory with
   `evaluateEntitlementsFromStoredRules`, before and after, with no platform calls. The result has four
   kinds: gain, lose, role change, and *details* (same role, but groups or teams change). The last one is
   needed because most department rules only add groups.
3. **Confirm** calls PUT, which checks again and then calls the RPC with the signed-in user's session.
   Service role is not allowed, because the RPC needs `auth.uid()`.

### Tradeoffs

- **Version check.** The RPC has no expected-version parameter, so the route compares the stored version
  with the version the editor loaded and returns 409 ("Someone else changed this rule. Reload to see the
  latest version.") when they differ. Between that read and the RPC there is a short window. A save that
  landed inside it is detected afterwards (the version jumps by more than one) and reported as
  `concurrentChange`, which the UI shows as a warning. Closing the window needs a `p_expected_version`
  argument on the RPC, which is a migration and was out of scope.
- **Local bypass.** With `DEV_AUTH_BYPASS` there is no Supabase session, so the RPC cannot run. The bypass
  can view the rules and the preview, but saving returns 403.

## UI notes

- `/access-overview` is split into tabs: Platform access, Rules, Admin access. The tab is in the URL hash,
  so `/admin-access` → `/access-overview#admin-access` still works. The hash is unknown until hydration and
  no tab mounts before it is read, so opening Admin access never starts the platform checks. A tab mounts
  on first visit and then stays mounted while hidden, so switching back does not scan every platform again.
- The matrix needs its own scroll box for the sticky header, so `Table` (`components/ui/table.tsx`) takes an
  optional `containerClassName`. Existing tables are unchanged.
- `bg-muted` is translucent, so sticky cells use an opaque `bg-card` base with the muted colour layered on top.
- The sheet opens without a `SheetTrigger`, so it returns focus to the cell itself on close.
