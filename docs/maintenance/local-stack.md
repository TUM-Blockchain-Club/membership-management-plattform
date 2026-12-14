# Local Supabase stand-in ("local stack")

On macOS set `PG_BIN` to the PostgreSQL binary directory. The stand-in uses `ps` there to check
its child processes before stopping them because macOS has no Linux `/proc` filesystem.
The command check includes the PostgREST configuration path for this stack.

> **Development only.** The local stack uses a published JWT secret, published API keys, a
> published sign-in password and a database without passwords. Never expose its ports, never
> point it at real data and never reuse its keys anywhere else.

One command starts a throwaway, Supabase-compatible backend without Docker or the Supabase CLI:

| Component | What it is | Port |
| --- | --- | --- |
| Gateway | `scripts/local-stack/gateway.mjs`, one Node process that answers like a Supabase project URL: `/rest/v1`, `/auth/v1`, `/storage/v1` | base + 1 |
| Postgres | Postgres 17 or 16 cluster in the stack directory, `127.0.0.1` only | base + 2 |
| PostgREST | PostgREST 12 behind the gateway | base + 3 |

The default port base is `54320` (gateway `54321`, like `supabase start`). Use it for:

- running this platform with `pnpm dev` and `DEV_AUTH_BYPASS=true`;
- running the club website (`/home/user/website`) against the same data with the anon key;
- end-to-end tests: every agent or test run starts its own instance with its own directory and port base.

## Commands

| Command | Effect |
| --- | --- |
| `pnpm local:start` | Creates the cluster on first run, applies all SQL, starts Postgres, PostgREST and the gateway, writes the env files. Idempotent: running it again only starts what is not running. |
| `pnpm local:stop` | Stops the gateway and PostgREST (by the PIDs recorded in `<dir>/run/`) and Postgres (`pg_ctl stop`). Never touches other processes. |
| `pnpm local:status` | Shows what is running (exit code 3 if anything is stopped). |
| `pnpm local:reset` | Stops the instance, deletes its directory (only if it contains the `.local-stack-instance` marker) and starts a fresh one. |
| `pnpm local:env` | Prints the platform and website env lines (and rewrites `<dir>/platform.env`, `<dir>/website.env`). |
| `pnpm local:apply` | (Re)applies SQL to the running database, see [SQL files](#sql-files). `pnpm local:apply --force` re-applies the recruiting files even if unchanged. |
| `pnpm local:psql` | Opens `psql` as `postgres` (superuser). Extra arguments are passed through, e.g. `pnpm local:psql -c 'select 1'`. |
| `pnpm local:session [email]` | Signs in a member through the auth stub and prints a `Cookie` header value with a real session (default: the seeded President). |
| `pnpm local:selftest` | Starts an isolated instance (temporary directory, port base `54960`), checks REST, auth and storage, then stops and deletes it. |

All commands are `node scripts/local-stack/stack.mjs <command>` underneath and read:

| Variable | Default | Meaning |
| --- | --- | --- |
| `LOCAL_STACK_DIR` | `<repo>/.local-stack` (git-ignored) | Instance directory: `pgdata/`, `storage/` (object bytes), `logs/`, `run/` (PIDs, PostgREST config), env files. |
| `LOCAL_STACK_PORT_BASE` | `54320` | Gateway = base+1, Postgres = base+2, PostgREST = base+3. |
| `PG_BIN` | first of `/usr/lib/postgresql/17/bin`, `/usr/lib/postgresql/16/bin` | Postgres binaries. |
| `LOCAL_STACK_SELFTEST_PORT_BASE` | `54960` | Port base of the self-test instance. |
| `LOCAL_STACK_SELFTEST_KEEP` | unset | `true` keeps a failed self-test instance directory for inspection. |

When run as root, `initdb`/`pg_ctl` run as the `postgres` OS user, so `LOCAL_STACK_DIR` must be
reachable by that user (not inside a `0700` directory such as a private temp folder).

## Running the platform

```bash
pnpm local:start
set -a; . .local-stack/platform.env; set +a
pnpm dev -p 3000
```

`platform.env` contains `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `DEV_AUTH_BYPASS=true` and
`DEV_AUTH_BYPASS_MEMBER_ID=1` (the seeded President). You can also copy the lines into
`.env.local` (never commit it). Open `http://localhost:3000/home`; the dev bypass only works on
`localhost`/`127.0.0.1`. Use another `DEV_AUTH_BYPASS_MEMBER_ID` to act as another seeded member.

The dev bypass has no Supabase user, so routes that call `auth.getUser()` themselves (for example
`/admin-access`, which then redirects to `/signin` and on to `/home`) need a real session. The auth
stub issues one for any member email with the local password:

```bash
curl -H "Cookie: $(pnpm -s local:session)" http://localhost:3000/admin-access
curl -H "Cookie: $(pnpm -s local:session jule.exempel@tum-blockchain.example)" http://localhost:3000/api/admin-access  # 403, not board
```

A request with a session cookie runs as that member (RLS as `authenticated`), not through the
bypass. In a browser, set the printed cookie for `localhost` in the developer tools.

Note: `next dev` (16.x) may append a generated block to `AGENTS.md`; do not commit that change.

## Running the website

```bash
set -a; . /path/to/platform/.local-stack/website.env; set +a   # SUPABASE_URL, SUPABASE_ANON_KEY
cd /home/user/website && pnpm dev -p 3001
```

`/about` lists the seeded members from `public_members` and the departments from
`cms_departments`. `public_members.picture_url` only exposes `https://` URLs, so the local
members have no pictures.

## Several instances in parallel

Every instance is fully isolated by its directory and port base:

```bash
LOCAL_STACK_DIR=$PWD/.local-stack LOCAL_STACK_PORT_BASE=55100 pnpm local:start
LOCAL_STACK_DIR=/srv/e2e-a       LOCAL_STACK_PORT_BASE=55200 pnpm local:start
```

Use the same two variables for every later command (`stop`, `env`, `apply`, ...). Pick bases at
least 4 apart; `start` refuses ports that are already in use. Each worktree has its own default
`.local-stack/`, but they all default to port base 54320, so give each agent its own base.

## API surface

### `/rest/v1` (real)

Proxied to PostgREST with all request headers (`apikey`, `Authorization`, `Prefer`,
`Accept-Profile`, `Content-Profile`, `Range`, ...). As with Supabase's Kong, a request without
`Authorization` uses the `apikey` as the Bearer token, an unknown `apikey` is rejected with 401,
and a request without either is rejected. PostgREST runs with `db-anon-role=anon`, schemas
`public` (and the gateway-internal `local_api`, which the gateway refuses for clients), and
`db-extra-search-path=public,extensions`. `pnpm local:apply` sends `notify pgrst, 'reload schema'`.

### `/auth/v1` (stub)

| Endpoint | Behaviour |
| --- | --- |
| `GET /settings`, `GET /health` | Static JSON. |
| `POST /token?grant_type=password` | Accepts any `members_main."TBC Email"` (or existing `auth.users` email) with the password `local-stack-password` and returns a Supabase-shaped session (HS256 access token, `role=authenticated`, `sub` = `auth.users.id`, `email`). Creates the `auth.users` row on first sign-in and links `members_main."UUID"`. |
| `POST /token?grant_type=refresh_token` | Re-issues a session for a valid local refresh token. |
| `GET /user` | 401 JSON error without a valid user token; the user built from the token otherwise. |
| `POST /logout` | 204. |
| `/otp`, `/magiclink`, `/signup`, `/recover`, `/verify`, `/resend`, `/authorize` | 400 JSON error (Google OAuth, email and OTP flows do not exist locally). |

### `/storage/v1` (shim implementing what `@supabase/storage-js` v2 calls)

Upload (`POST`/`PUT /object/:bucket/:path`, raw body or multipart, `x-upsert`), download
(`/object/:bucket/:path`, `/object/authenticated/...`, `/object/public/...`), `HEAD` (exists),
`/object/info`, `list`, `move`, `copy`, `remove`, `createSignedUrl(s)` and `GET` of signed URLs,
`createSignedUploadUrl` + `uploadToSignedUrl`, `getPublicUrl` paths, and bucket
list/get/create/update/empty/delete. Image transformation URLs serve the original file.

Authorisation is the real thing: every object read or write is a PostgREST RPC into schema
`local_api` (see `supabase/local/00_supabase_stubs.sql`) made with the **caller's** JWT, so
PostgREST switches to `anon`/`authenticated`/`service_role`, sets `request.jwt.claims`, and the
`storage.objects` RLS policies from the migrations decide. A plain upload needs an INSERT policy;
upsert, update, move and download also need SELECT (and UPDATE), as on hosted Supabase. Bucket
`file_size_limit` (413, `EntityTooLarge`) and `allowed_mime_types` (415, `InvalidMimeType`, with
`image/*` wildcards) are enforced; errors use Supabase's
`{ statusCode, error, message, code }` shape. Signed URL and signed upload tokens are HS256 tokens
with an expiry (`exp`); a signed upload writes with elevated rights and records the owner from
the token, like Supabase. Bytes are stored under `<dir>/storage/<bucket>/<path>`; the default
request cap is 50 MB.

Why PostgREST RPC instead of a Postgres driver: `pg` is not installed and spawning `psql` per
request is slow and needs careful quoting; PostgREST already performs exactly the role switch and
claims setup that Supabase uses, so RLS behaves identically.

### Keys and JWTs

`HS256` with the local-only secret `LOCAL_STACK_DEV_ONLY_JWT_SECRET` in
`scripts/local-stack/lib.mjs`. The anon and service-role keys are deterministic (same in every
instance) and expire in 2100. `DATABASE_URL` is `postgresql://postgres:postgres@127.0.0.1:<base+2>/postgres`
(trust authentication on `127.0.0.1`; the password is ignored).

## SQL files

`pnpm local:start` applies everything on a new database; `pnpm local:apply` applies what is new.
A ledger (`local_stack.applied_files`, file + sha256) decides:

| Order | File | When |
| --- | --- | --- |
| 1 | `supabase/local/00_supabase_stubs.sql` | every apply (idempotent) |
| 2 | `supabase/local/10_base_schema.sql` | once |
| 3 | repo migrations below, in this order | once each; a later edit only prints a warning |
| 4 | `supabase/recruiting.sql`, then `supabase/recruiting_e*.sql` sorted | when present, again whenever the file content changes (or with `--force`); they must be idempotent |
| 5 | `supabase/local/90_seed.sql` | every apply (re-runnable upserts) |

Any other `supabase/*.sql` file prints a warning and is skipped until it is added to
`REPO_MIGRATIONS` in `scripts/local-stack/stack.mjs`. After editing a "once" file, run
`pnpm local:reset`.

### Repo migrations applied for real (in this order)

1. `events_external_metadata.sql`
2. `event_interest.sql`
3. `lectures.sql` (drops the events-based attendance prototype; only safe on a fresh database)
4. `attendance_secure_check_in.sql`
5. `nft_requests.sql`
6. `nft_publication_consent.sql`
7. `newsletter_projects.sql`
8. `coffee_chats.sql`
9. `admin_access.sql` (turns `cc_admins`/`nft_admins` into views; must follow 5 and 8)
10. `event_grants.sql`
11. `yearbook.sql`
12. `members_board_access.sql`
13. `members_default_role.sql`
14. `members_passive_ex_core.sql`
15. `public_members.sql`
16. `link_redirect_assets.sql`
17. `member_picture_wall.sql`
18. `member_pictures_limits.sql`

### Reconstructed or stubbed (no creation script exists in the repo)

`supabase/local/00_supabase_stubs.sql` (Supabase platform objects):

- roles `anon`, `authenticated`, `service_role` (`bypassrls`), `authenticator` (login, noinherit,
  member of the three), placeholder `supabase_admin`;
- schemas `extensions` (`pgcrypto`, `uuid-ossp`), `auth`, `storage`; Supabase default grants and
  default privileges on `public`;
- minimal `auth.users`; `auth.uid()`, `auth.role()`, `auth.email()`, `auth.jwt()` reading
  `request.jwt.claims` (and the legacy per-claim settings);
- `storage.buckets`, `storage.objects` (with generated `path_tokens`), RLS enabled on both,
  `storage.foldername()`, `storage.filename()`, `storage.extension()`, all privileges for the API
  roles (RLS decides, as on Supabase);
- gateway helpers in schema `local_api` (not exposed to clients).

`supabase/local/10_base_schema.sql` (production objects, reconstructed from
`docs/database/schema.md`, `lib/types/database.types.ts` and the app's queries):

- `members_main` (all documented columns plus `GitHub`, which `public_members` reads) with RLS:
  authenticated read, own-row update, board insert, special-access insert/update; the
  `on_auth_user_created` trigger and the guest/core guard trigger (bodies replaced by
  `members_default_role.sql`). **Differences:** `id` is an identity column (production: plain
  `bigint`).
- `check_email_has_special_access()` / `has_special_access()`: **stub, always false** (production
  hard-codes emails). Use `DEV_AUTH_BYPASS_SPECIAL_ACCESS=true` to emulate special access in the app.
- `current_member_id()` (replaced by `nft_requests.sql`).
- `events` (base columns), `event_registrations` with the documented RLS.
- `cms_departments` (`name`, `short_name`, `description`, `published`), anon reads published rows.
- `link_redirect_definitions`, `link_redirect_clicks` (service role only).
- Buckets `member-pictures` (public) and `event-qr-codes`; `member-pictures` policies are an
  **approximation**: authenticated members read, and upload/update files named `<member id>.*` or
  `<member id>-*`.
- Not reproduced: the `allow_only_test_domain` / `handle_new_user_test` auth triggers, Supabase
  Realtime, Edge Functions, email sending, image transformations, OAuth.

### Seed (`supabase/local/90_seed.sql`, synthetic)

| id | Name | Role / Status | Department |
| --- | --- | --- | --- |
| 1 | Alex Example | Board Member / Active | President |
| 2 | Bianca Beispiel | Board Member / Active | Vice President |
| 3 | Chris Muster | Board Member / Active | Marketing |
| 4 | Dana Probe | Board Member / Active | Legal & Finance |
| 5 | Eli Testmann | Board Member / Active | Industry |
| 6 | Fran Platzhalter | Board Member / Active | IT & Development |
| 7 | Gabi Dummy | Board Member / Active | Web3 Talents |
| 8 | Hanna Fiktiv | Board Member / Active | External Relations |
| 9 | Ivo Sample | Board Member / Active | Research |
| 10 | Jule Exempel | Core Member / Active | IT & Development |
| 11 | Kai Mockup | Core Member / Active | Marketing |
| 12 | Lia Ruhend | Ex-Core Member / Passive | Research |

TBC emails are `firstname.lastname@tum-blockchain.example`; auth user ids are
`00000000-0000-4000-a000-0000000000<id>`. The seed also adds the seven `cms_departments` rows and
three events relative to the current date.

## Troubleshooting

- **`Port … is in use`**: another instance (or service) uses that base. Pick another
  `LOCAL_STACK_PORT_BASE`, or stop the other instance with its own `LOCAL_STACK_DIR`/base.
- **`initdb … Permission denied`** when running as root: the stack directory is not reachable by
  the `postgres` user. Use a directory below the repo or `/tmp/<name>` with mode `0755`.
- **Logs**: `<dir>/logs/postgres.log`, `postgrest.log`, `gateway.log`.
- **New table/column not visible through REST**: run `pnpm local:apply` (it reloads PostgREST's
  schema cache), or `pnpm local:psql -c "notify pgrst, 'reload schema'"`.
- **A migration fails on `apply`**: the psql error is printed; fix the file and run
  `pnpm local:apply` again (recruiting files) or `pnpm local:reset` (everything else).
- **Stale PID files** after a crash: `pnpm local:stop` ignores PIDs that no longer run the
  expected command, then `pnpm local:start`.
