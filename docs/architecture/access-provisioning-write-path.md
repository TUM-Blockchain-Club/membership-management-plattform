# Access provisioning write path (Steps 4 and 5)

Platform Access compares who should have access with who has it. Step 4 adds the only way a change reaches a platform: a recorded plan whose changes a manager approves and then runs.

## Flow

1. **Plan.** "Plan changes" on a platform card calls `POST /api/access-provisioning/runs`. The orchestrator reads the platform with `dryRunDiff` only and records one run and its actions. Changes already waiting in another open run are skipped and counted, not queued twice. The button then becomes "Go to changes".
2. **Approve.** Every automated change waits for approval in one list in the Changes tab ("To review"), with manual tasks beside it. A manager approves or rejects changes one by one, selected, or all at once. Approving changes nothing on a platform.
3. **Run.** "Run approved" (or Run on one run in Recent runs) calls `POST .../runs/[id]/execute` for every open run with approved changes. The orchestrator diffs the platform again, then runs each approved action one at a time. A change the platform no longer needs is skipped as `no_longer_needed`. Nothing is retried automatically. The result shows as a toast; failures name the platform and the reason from the action's `error_code`, and stay until dismissed. Right after a run, every platform on the Platform access tab is checked again (`notifyChangesRan` in `runEvents.ts`), and the server clears every cached check, so none comes from the cache. Each run in Recent runs expands into its change log (`GET /api/access-provisioning/actions?runId=`).
4. **Manual tasks.** Changes for manual platforms, and changes an adapter hands back as `queued_manual`, become open tasks. A manager makes them by hand and marks them done.
5. **Cancel.** A planned run can be cancelled. Every action not yet run becomes `cancelled`; results already recorded stay. A run still `executing` 15 minutes after its latest execution began has stopped (a server function lives at most 5 minutes) and can be cancelled too: the action it was making becomes `failed` with `interrupted`, and the Changes tab lists it under "Interrupted changes" to be checked on the platform by hand.

`lib/server/access-provisioning/orchestrator.ts` is the only caller of `grantAccess` and `revokeAccess`. `tests/access-provisioning/orchestrator.test.mjs` scans the source tree and fails if any other non-adapter file calls them.

## Classification

| Class | When | Starts as |
| --- | --- | --- |
| `manual` | The adapter is manual, or a write returned `queued_manual` | `open` |
| `approval` | Every other change | `pending_approval` |

`auto` (started as `approved`, ran without a decision) is no longer produced; rows planned before 2026-12-18 may still carry it. `classification_reasons` flags what deserves a closer look: `revoke`; `privileged_role` (catalog flag); `unknown_role` (missing from the catalog); `privileged_access` (privileged access the role cannot express, `isPrivilegedItem`, e.g. the board Google group); `adapter_requires_approval`; `member_editable_identifier` (GitHub username, University Email). A plain grant has no reason.

TBC Email is treated as trusted. In production, row-level security lets a member update only their own row, and `trg_enforce_member_role_and_department_changes` rejects a TBC Email change by anyone who is not a board member or special-access user. Board members can still change it, which is one reason a revoke always needs approval.

Nobody may approve an action that gives themselves a privileged role or privileged access. The check matches the action's member id and the decider's own accounts (TBC Email, University Email, GitHub). Rejecting such an action, or approving a change that lowers your own access, is allowed.

## Timeouts and idempotency

- Writes are bounded by an `AbortSignal` that the adapters pass to `fetch`, so a timeout cancels the request instead of leaving it running behind a `Promise.race`. A timed-out action is `failed` with code `timeout`.
- Revoking an account that is already gone is `skipped` with code `absent` (GitHub 404, Supabase, Tally, Vaultwarden).
- GitHub reads protected logins from the vault secret `github.protected_logins` and refuses every revoke and role change while it is missing. GitHub and Google Workspace re-read the live role at revoke time and skip owners and admins.
- Protected accounts are never demoted either. The diff lists an account with a protected role or identifier under "Protected" instead of planning a role change (a Google group OWNER whose rules say MEMBER stays OWNER). At write time, a role change is refused with code `protected` when the live role or the address is protected: Google Workspace and GitHub re-read the live role, Supabase and Vaultwarden (including collection adapters such as Vercel) check the live member list. Tally has no role-change API, and Notion, Mailgun and the manual platforms turn role changes into manual tasks.
- A failed write stores a short `error_code` only: `platform_rejected` (HTTP 4xx), `platform_denied` (401/403), `platform_not_found` (404), `platform_error` (5xx), `rate_limited`, `timeout`, `shared_collection`, or `adapter_failed`. The dashboard turns it into a sentence (`ERROR_LABELS` in `lib/accessProvisioningRuns.ts`).
- An action is claimed with a compare-and-set from `approved` to `executing`, so two runs cannot execute it twice. A run stuck in `executing` is recovered only by cancelling it (see Cancel above); a late result from the stopped function cannot overwrite the `interrupted` mark.

## Vercel and Vaultwarden

Vercel access is a collection inside the shared Vaultwarden organization. `desired.ts` counts everyone desired for the Vercel collection as a desired Vaultwarden member with role `user`, so a Vaultwarden plan never removes them from the organization. Changing a Vercel rule also refreshes the Vaultwarden check.

The Vercel collection (`vaultwarden.vercel_collection_id`) must hold the Vercel login and nothing else, because access is granted per collection: giving someone a collection that also holds IT passwords gives them those too. Create a nested collection such as `IT & Development/Vercel` (nesting is only a name; access to `IT & Development` does not include it), move the login there, remove it from the parent, and store the new collection's ID. The Vercel adapter is a `dedicatedCollection`: with the native API it counts the collection's items (`GET /api/ciphers/organization-details`) before every grant and refuses with `shared_collection` while there is more than one.

Vaultwarden has no Custom role: it stores a Manager and reports it as Custom (type 4), with `editAnyCollection`, `deleteAnyCollection` and `createNewCollections` set when the Manager may manage every collection. The native client reads type 4 as Manager, and writes a Manager who manages every collection the way the web vault does (type 4 with those three permissions). Without this, a "Custom → Manager" change succeeded and showed up again on the next check. The member list is read with `includeGroups=true`, because a native member update replaces the member's groups.

A Manager who can open every collection (Vaultwarden's `access_all`) has the role `manager_all_collections`, so a rule that makes someone a plain `manager` plans taking that access away instead of matching. Only the role a write names decides `access_all`: owners and admins always have it, a Manager only with `manager_all_collections`. Access an old role implied is never carried into a new one, so an Admin made Manager loses it (it was carried over until 2026-12-18, which left a demoted Admin able to open every collection). A collection cannot be taken from a member with `access_all`; that revoke fails with `access_all` until their organization role is changed.

## Data

`supabase/access_provisioning_runs.sql` creates `access_provisioning_runs` and `access_provisioning_actions` (see `docs/database/schema.md`). Managers read them through row-level security; only the server writes them, with the service-role client after its own permission check. No raw API responses, error text or secrets are stored: only `error_code`.

## API

All routes require the Platform Access permission and answer `Cache-Control: private, no-store`. Writes also need a real sign-in, not the local dev bypass.

| Route | Does |
| --- | --- |
| `GET /api/access-provisioning/runs` | Recent runs |
| `POST /api/access-provisioning/runs` | Plan (`{ platformIds, memberIds? }`) |
| `POST /api/access-provisioning/runs/[id]/execute` | Run the run's approved changes |
| `POST /api/access-provisioning/runs/[id]/cancel` | Cancel a planned run |
| `GET /api/access-provisioning/actions?status=` | Actions by status (default: waiting and open); `?runId=` lists every action of one run |
| `POST /api/access-provisioning/actions/[id]/decision` | `{ decision: "approve" \| "reject" }` |
| `POST /api/access-provisioning/actions/batch-decision` | `{ actionIds: string[], decision: "approve" \| "reject" }` |
| `POST /api/access-provisioning/actions/[id]/done` | Mark a manual task done |
| `GET /api/access-provisioning/lifecycle` | Pending member changes (`pending`, `ready`, `waiting`) |
| `POST /api/access-provisioning/lifecycle/process` | "Process now"; with `Authorization: Bearer <CRON_SECRET>` instead, the cron |
| `GET /api/access-provisioning/lifecycle/process` | Vercel Cron only: bearer secret, no session |
| `POST /api/access-provisioning/members/[id]/approve-revokes` | Approve that member's waiting removals |

## Lifecycle automation (Step 5)

Member changes plan themselves. `supabase/access_provisioning_lifecycle.sql` adds one `AFTER` trigger on `members_main` (insert, delete, and an update that changes `Status`, `Role`, `Department`, `TBC Email`, `University Email` or `GitHub`). It upserts the member's single pending row in `access_provisioning_member_events`; a second change before processing merges into it. The trigger body catches every error and only raises a warning, so a queue problem can never block or roll back a member save. Rollback: `drop trigger if exists access_provisioning_member_events_queue on public.members_main;`

`reconcileMembers(memberIds, { trigger, startedBy })` in `lib/server/accessProvisioningLifecycle.ts` is the single public entry point that plans. It never executes: its changes wait for approval like any other. It checks no permission itself: server code calls it after its own check. The processor `processLifecycleQueue()` calls it for every settled event. How the joiner funnel uses it: [joiner-funnel-integration.md](joiner-funnel-integration.md).

| Rule | How |
| --- | --- |
| One run | All settled events in one `lifecycle` run over every platform, planned with `memberIds`, so only those members' identifiers can get actions |
| Settle | An event is processed once its latest change is 2 minutes old; quick edits merge first |
| Deleted members | Removals are planned from the event's identifier snapshot, which is then set to null |
| Changed identifiers | When `TBC Email`, `University Email` or `GitHub` changes, the event keeps the value from before the first pending change. Accounts under it are planned for removal (approval) and the new identifier gets the usual grants; an old identifier that now belongs to another member is left alone. Manual platforms get a removal task and an add task. The old values are set to null after processing |
| Supersede | The member's earlier `pending_approval`, `approved` or `open` actions created before the latest change become `cancelled`, `error_code` `superseded`; the event records the new run in `superseded_by` |
| Already planned | A change planned since the member's latest change, or already queued, is not planned again |
| Execute | Never automatic: the run's changes wait for approval in the Changes tab, and a manager runs them (`notExecuted: 'needs_approval'`) |
| Leavers | A member who leaves Active gets removals, which always need approval. "Approve all for this member" approves only that member's removals, one by one through the usual decision, so self-approval of privileged access stays refused |
| Manual platforms | They cannot read who has access, so their tasks come from the member's change: the old Status, Role and Department against the new ones |
| Exactly once | An event is marked processed with a compare-and-set on `change_count`; a change merged in during processing keeps it queued. Processing it again plans nothing |
| Platform down | If a platform cannot be read, the event stays queued (for up to 24 hours) and the next cycle plans what is still missing |
| Crash | A claim older than 15 minutes is taken over |

Triggers: Vercel Cron every 15 minutes (`vercel.json`, `GET` with `Authorization: Bearer <CRON_SECRET>`, compared in constant time; a run it starts has `started_by` null), and "Process now" in the Changes tab for a manager. A wrong or missing secret is rejected before anything is read, and never falls back to a session.
