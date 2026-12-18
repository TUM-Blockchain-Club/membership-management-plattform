# Platform access tab

The Platform access tab of `/access-overview` compares the stored rules with each checked platform and changes
nothing. It shares the Platform Access permission with the Rules tab (see `access-rulebook-editor.md`); Admin
access is separate.

## Layout

- **Summary**: one row per checked platform with its connection status and the number of people who are
  correct, missing access, should lose access, have the wrong role or can't be matched. Each row fills in when its
  platform answers. Selecting a row opens that platform's details.
- **By platform**: one card per platform with filter tabs (Missing, Should lose, Wrong role, Can't be matched,
  Protected), a search and a table. Every card opens on Missing. Google Workspace lists one row per person with
  their groups as chips, instead of one row per group membership. "Can't be matched" rows have an Edit profile
  button that opens the same member editor as the Members page, so the missing GitHub username or University Email
  can be added. Each card ends with a "Plan changes" button, which becomes "Go to changes (n)" once something is
  planned (see `access-provisioning-write-path.md`). Manual platforms have no card; their connection status is in
  the summary only.
- **By member**: one row per person and one column per checked platform. Each cell shows correct, missing, should
  lose, wrong role, can't be matched, protected, not applicable or not checked, as an icon with text for screen
  readers. "Only members with issues" is on by default; protected owner accounts alone do not count as an issue.

Counts are people, not memberships: someone missing three Google groups counts once.

## Data

`GET /api/access-overview/<platform>` returns the summary from `lib/server/access-provisioning/overview.ts`. Every
entry carries `memberKey` (`members_main.id`, or `null` for a platform account that matches no member), and the
summary carries `correctMemberKeys`: members who should have access and have exactly that. Nothing else personal
was added. The page joins the keys with the member directory the dashboard already loads for the Members page, so
names and statuses for correct members never travel through this API. The transforms live in
`app/dashboard/tabs/access-overview/platform/accessViews.ts` and are unit-tested.

## Cache

Each check asks GitHub, Google and the other platforms, so `lib/server/accessOverview.ts` keeps a completed result
for 2 minutes (`ACCESS_CHECK_CACHE_MS`):

- The permission check runs on every request, before the cache is read.
- Refresh sends `?refresh=1`, which asks the platform again and replaces the cached result.
- Only completed comparisons are kept. A failure, a timeout or missing credentials are checked again next time;
  the connections list is kept only when no platform failed.
- Saving a rule clears that platform's cached result, so the next check uses the new rule.
- Running changes clears every cached result, and the open page checks every platform again right away.
- Two requests at the same time share one check.
- The cache lives in one server instance. Another instance may run its own check; that costs time, not
  correctness, because every result shows when it was checked.

## Accessibility

- A polite status region announces "Checking platforms…" and then the outcome.
- Buttons keep their visible text at the start of their accessible name (for example "Refresh GitHub").
- Success and warning colours come from the `--success` and `--warning` tokens in `app/globals.css`. The app has
  only a dark theme, so each token has one value, at least 7:1 against cards.
- Tables scroll sideways on narrow screens with the name column fixed.

## Look

- Explanations the layout already makes clear are left out: no hint above each list, no description under the
  summary, no paragraph under Plan changes.
- Borders use the theme's `--border` colour. `app/globals.css` sets it as the base border colour for every
  element, as shadcn expects; before that, a bare `border` or `divide-y` drew in the near-white text colour.
- Errors from planning or running show as a toast at the bottom right. A run with failures names each platform and
  its most common reason, and stays until dismissed.
