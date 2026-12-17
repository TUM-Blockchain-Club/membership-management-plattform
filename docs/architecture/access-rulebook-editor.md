# Access rulebook editor (Rules tab)

The **Rules** tab on `/access-overview` edits `access_provisioning_rules`: which role each group of members
should have on each platform. It changes only the stored rules. Nothing is sent to a platform; the
Platform access tab then shows the difference between the rules and each platform.

The role list lives in TypeScript, and every write goes through the `upsert_access_provisioning_rule` RPC,
which versions the rule and writes the audit row. `supabase/migrations/2026-12-16_08_access_provisioning_rule_hierarchy.sql` adds the
`status` and `member` rule subjects and the tables behind the group and team pickers.

## Pieces

| Piece | File |
| --- | --- |
| Role catalog per platform | `roles` (and `ruleMetadataLists`) on each adapter in `lib/server/access-provisioning/adapters/*` |
| Shared types and wording | `lib/accessRules.ts` |
| Rows, validation, metadata merge, preview | `lib/server/access-provisioning/rulebook.ts` (pure, unit-tested) |
| Data access and the RPC call | `lib/server/accessRules.ts` |
| API | `app/api/access-rules/route.ts` (GET, PUT), `app/api/access-rules/preview/route.ts` (POST), `app/api/access-resources/[platform]/route.ts` (GET stored list, POST read from the platform) |
| Group and team pickers | `lib/server/accessResources.ts`, each adapter's `listResources` |
| UI | `app/(dashboard)/access-overview/_components/rules/` |
| Tests | `tests/access-provisioning/{role-catalog,rulebook,access-rules-api}.test.mjs` |

## Permissions

All three routes use the Platform Access permission (`requireAccessOverviewSession()` →
`can_manage_access_provisioning()`), the same check as the Platform access cards, and the tab follows the
same `showPlatformAccess` flag. The page opens only with this permission; Admin access inside it also needs
the board permission.

### Access Management is its own row

Who has the Platform Access permission is decided by the rulebook itself: the platform `access-management`
(role `manager`, adapter `adapters/access-management`), applied by `supabase/migrations/2026-12-16_09_access_management_permission.sql`.

- Its rules may only name the President, Vice President or Head of IT seat, or a single member. Every other
  cell in its column is read-only (`ruleSubjectAllowed`), and the API and a database trigger refuse them too.
- The three seats get `manager` by default. A member rule gives it to anyone else, or takes it from a seat
  holder with No access. Seat rules cover Active members only.
- `public.access_management_allows(member_id)` is the one evaluation. `can_manage_access_provisioning()`,
  every RLS policy that uses it, the sidebar and the local bypass all go through it, so the page, its data
  and its link always agree.
- Nobody can lock everyone out. Deferred constraint triggers on `access_provisioning_rules` and
  `members_main` (`Status`, `Role`, `Department`, `TBC Email`) refuse, at commit, any change after which no
  member with a TBC Email could open the page (SQLSTATE 23514, shown in the editor). Give someone else access
  first, or hand a seat over in one transaction.
- Access Management has nothing to provision: it is not a checked platform and its connection is "automatic".
Responses are `Cache-Control: private, no-store`. Errors are logged with the action, error name, table and
code only, never member data.

`GET` reads `members_main` names (no addresses), because every member is a row of its own that can be set
apart. It is returned only to managers.

### Pitch follows Google Workspace

Pitch has no rules of its own. People sign in to Pitch with Google, the club's workspace sees everything,
and it is on the free plan, so everyone with a Google Workspace account is a Pitch **Admin** (its only role).

- The Pitch adapter declares `derivedFrom: { platformId: 'google-workspace', role: 'admin' }`, mirrored by
  `DERIVED_ACCESS` in `lib/server/access-provisioning/desired.ts` (a test checks they match).
- Desired Pitch access is the Google Workspace result with the role replaced by `admin`; stored Pitch rules
  and grants are ignored. A Google Workspace rule change also refreshes Pitch.
- The Pitch column mirrors the Google Workspace column and is read-only; the API refuses Pitch rules. The
  review step of a Google Workspace change says it also changes Pitch.

## Role catalog

Each adapter declares `roles: { id, label, privileged }[]`. The `id` is the exact `target_role` text the
rules store (for example `MEMBER` for Google Workspace, `Read-only` for Supabase). The PUT route accepts only
these ids, case-sensitively; `null` means no role. `role-catalog.test.mjs` keeps a copy of every seeded
rule and fails when a seeded role is missing from its platform's catalog.

| Platform | Roles (admin-level in bold) | Lists the editor edits |
| --- | --- | --- |
| GitHub | `member`, `outside_collaborator`, **`admin`** ("admin / owner (removal is manual)") | teams (picked from the organization's teams) |
| Google Workspace | `MEMBER`, **`SUPER_ADMIN`** ("Super admin (granted by hand in Google Admin)"), `SUSPENDED` ("Suspended account", for the Left and Kicked out rows) | groups (picked from the domain's groups) |
| Tally | `member`, ~~`owner`~~ (listed disabled: the workspace is not the club's) | |
| Vaultwarden | `user`, **`manager`**, **`admin`** | collections |
| Vercel | `vaultwarden_collection_member`, `read_only`, **`manage`** | |
| Supabase | `Read-only`, `Developer`, **`Administrator`** | |
| Mailgun | `basic`, **`admin`** | |
| Notion | `teamspace_member`, **`board_group`** | teamspaces |
| Plausible | `viewer`, `editor`, **`admin`** | |
| Ghost | `contributor`, `author`, `editor`, **`admin`** | |
| WhatsApp | `community_member`, **`admin`** | groups |
| Pitch | `member`, **`admin`** | |

Admin-level means the role can manage other people's access, API keys, billing or every teamspace; the
editor warns before saving one. Vaultwarden `manager` and Notion `board_group` count as admin-level for that
reason.

A role can be listed `disabled` with a `note`: the editor shows it greyed out with the note and the API refuses
it, unless the stored rule already has it (so other edits to that rule still save). Tally `owner` is the only
one today.

- **Google Workspace `SUPER_ADMIN`.** Group memberships stay `MEMBER` either way. When a rule wants a super
  admin and the account is not one, the diff adds a manual task ("Make … a super admin in Google Admin") that
  needs approval; the automation never changes admin roles, and taking super admin away is always by hand.
- **Google Workspace `SUSPENDED`.** Meant for the Left and Kicked out status rows. The member joins no group,
  so their memberships are planned for removal, and an active account is planned for suspension
  (`users.patch {suspended: true}`) as an update `Member → Suspended` that always needs approval.
  The write re-reads the account and refuses super admins, delegated admins, the account the
  automation acts as and protected accounts (`it@`); none of them is planned either, they are listed as
  protected. No account is ever created for it, and a suspended account whose rules want it active again is a
  manual task ("Reactivate … in Google Admin"), never reactivated automatically. Only the suspending client
  asks for the `admin.directory.user` scope; every read keeps `admin.directory.user.readonly`. Account
  creation belongs to the joiner funnel (see [joiner-funnel-integration.md](joiner-funnel-integration.md));
  deleting accounts is not built.
- **Account tasks.** The check reads the domain's user list once. A member the rules give Google access
  whose account is suspended gets the task `Suspended → Member` ("Reactivate … in Google Admin"); one whose
  club email has no account gets `No account → Member` ("Create … in Google Admin"). Both are manual tasks
  listed under role changes, not as missing access, and no group is granted to them until the account is
  there. They stay listed until done: the club decided (Dec 2026) not to reactivate or create accounts just
  because the rules allow it, but to keep the record. A member without a club email stays under "Can't be
  matched" (TBC Email missing). If the user list can't be read, suspended accounts are still found from their
  group memberships and missing accounts are not judged.
- **Group owners and managers.** A member the rules give a group who is its owner or manager there (a
  department head in their department's group) has the access they should have: the higher group role is
  kept, counted as correct and not listed as protected. Owners are still never demoted or removed
  automatically; an owner the rules do not give the group stays protected.
- **Tally.** Adding members is automatic; every removal becomes a manual task (the workspace is not the club's,
  and Tally lets only the organization's creator remove users). Tally is therefore a hybrid platform.
- **Mailgun.** Only `basic` and `admin` can be assigned. Live accounts with other Mailgun roles are still read.

Owner-level roles (Google group `OWNER`, Supabase `Owner`, Vaultwarden `owner` and `custom`, Ghost and
Plausible owners) are left out on purpose: the engine could grant them but must never revoke them.
GitHub `admin` is the exception: it is the organisation owner role and a protected role in the GitHub
adapter, but the seeded rules give it to leadership, so it stays in the catalog. A rule can grant it;
taking it away again is a manual step, as its label says. Tally `admin` is listed for the same reason, but
the Tally adapter grants `member` only, so an admin is made by hand in Tally.

Manual platforms (Ghost, Plausible, WhatsApp, Pitch) have no API to check roles against. Ghost and
Plausible list their staff and site roles; WhatsApp and Pitch list the roles the rules use.

## Matrix rows and precedence

The matrix is a tree. Every row with children has a chevron; Expand all, Collapse all and a search box (which
shows matching rows with their parents) help with long lists.

- **Active members** (`default` `*`), listing every active member.
- **Leadership:** President and Vice President (`governance_role`), each listing its holder.
- **Board members** (`governance_role` `board_member`), listing one row per department head seat
  (`governance_role` `head_of_<department>`, e.g. `head_of_it`, `head_of_marketing`), each listing its holder.
  A seat is keyed by the department, not the person, so its rule stays when the head changes. A seat or
  department that has a rule but no member stays listed (as Vacant). Board members without a department are
  listed directly under Board.
- **Departments:** the distinct `Department` tokens in `members_main` (split on `,` `;` `/`, matched
  case-insensitively) plus every department that has a rule, each listing its active members. A rule's spelling
  wins over a member's. `President` and `Vice President` are seats, not department rows, unless a department rule
  already exists for them.
- **Other statuses:** one `status` row per non-Active `Status` (Passive, Honorary, Alumni, Advisor, Left,
  Kicked out), each listing its members. "Advisory…" statuses count as Advisor.
- Every member row edits that member's own rule (`member`, keyed by `members_main.id`), wherever the member
  appears.

**The most specific rule wins:** member → personal grant → seat (President, Vice President, Head of …) → Board
(heads only) → department → status. For Active members the status rule is `default` `*`; seats, Board and
department rules only apply to Active members. Every other status gets access only from its status row or a
member rule. Groups, teams and collections add up from the deciding row and every less specific row that gives a
role. Each cell can be:

- a role;
- **Not set** (no role): passes on to the next, less specific rule;
- **No access** (no role, `metadata.noAccess`): stops the less specific rules;
- for a member, no role but lists: keeps the inherited role and adds lists, or replaces them with
  `metadata.replaceLists` ("Choose every group for this member"), so an inherited group can be removed.

A cell shows its own rule solid and an inherited value muted. **A highlighted (amber) cell differs from what it
would inherit:** for a member, the role or the lists differ from what every other rule gives; for a seat, Board
or department, its role differs from the row above it (Board for a seat, Active members otherwise). Statuses
have nothing above them. A member is also highlighted when a personal grant changes what the rules alone give
(`withoutGrant` on the cell); the editor shows that value. A grant that only repeats the rules is not highlighted.
The editor states what the row gets without and with its rule, and a member rule can be
reset to inherit. Personal-grant rules (`explicit_grant`) are not edited in the matrix. Rules of platforms that
are no longer registered (Strapi) are not shown.

The retired "Include advisors" switch (`metadata.allowAdvisors`) is gone. The migration turned it into Advisor
status rules and per-advisor member rules, so no advisor's planned access changed, and the editor drops the key
on the next save of any rule that still has it.

## Group and team pickers

Platforms whose adapter has `listResources` (Google Workspace groups, GitHub teams) offer their lists in a
searchable picker. The stored list is shown; **Read from Google Workspace / GitHub** (POST
`/api/access-resources/[platform]`) reads the platform with its read-only API and stores:

- the resources in `access_provisioning_resources`. Google: the first read hides every existing group except the
  20 the migration lists, and groups created later are offered automatically. A resource that disappears is
  marked `missing_since` and no longer offered. Hide or show one with an `update` on `hidden`;
- who is in each in `access_provisioning_resource_memberships`, matched to members by club email or GitHub
  login. A member's editor shows what they were in when last read.

Until a platform has been read, the lists are typed as before. A Google group a rule names is also compared on
the Platform access tab, so it is not granted again on every run.

## Saving

1. The editor sends the full proposed rule: role or No access, enabled, `replaceLists` (member rules only)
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
