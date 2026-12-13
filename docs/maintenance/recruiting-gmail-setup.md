# Recruiting email: Gmail setup (Workspace super admin)

The recruiting workspace sends applicant emails **from `recruiting@tum-blockchain.com`** through the
Gmail API and reads reply **headers** to see who answered. It uses a Google Cloud service account
with **domain-wide delegation** that may impersonate only that one mailbox, with only two scopes.
Code: `lib/server/recruiting/mail/**`; jobs: `/api/cron/recruiting/*` (see `vercel.json`).

Until the steps below are done, nothing breaks: pipeline actions still work, emails stay `queued`
and the panel shows them as queued; the cron jobs answer `{ ok: false, error: "not_configured" }`.

## 1. Mailbox

1. Admin console → Directory → Users: make sure `recruiting@tum-blockchain.com` is a **licensed
   user** (a group or alias cannot be impersonated and has no Gmail API mailbox).
2. Give the board access to it the way you already do (shared password in the vault or Gmail
   delegation). Board members answer applicant replies **in Gmail**; the platform notices those
   replies too.

## 2. Service account in the platform's Google Cloud project

Use the Google Cloud project that already holds the platform's OAuth client (Supabase Google
sign-in). You need the Owner or Editor role there.

1. APIs & Services → Library → **Gmail API** → Enable.
2. IAM & Admin → Service accounts → Create service account, e.g. `recruiting-mailer`. Grant it **no
   project roles** (it needs none).
3. Open it → Keys → Add key → Create new key → **JSON**. The file downloads once; treat it as a
   secret (never commit it, never send it by chat or email).
4. Note the service account's **Unique ID** (OAuth 2 client ID, a long number) on its Details tab.

## 3. Domain-wide delegation (exactly two scopes)

Admin console (super admin) → Security → Access and data control → API controls → **Manage
Domain Wide Delegation** → Add new:

- Client ID: the service account's Unique ID from step 2.4
- OAuth scopes (comma-separated, exactly these two):

```
https://www.googleapis.com/auth/gmail.send,https://www.googleapis.com/auth/gmail.metadata
```

Delegation applies to every user of the domain in principle; the platform only ever requests
tokens with `sub = RECRUITING_MAILBOX`, and the scopes cannot read message bodies or settings.
Changes can take a few minutes (rarely up to 24 h) to apply.

### Why `gmail.metadata` and not `gmail.readonly`

Reply tracking only needs to know *that* an applicant wrote and when: `From`, `To`, `Date`,
`Message-ID` and the thread id. `gmail.metadata` gives exactly headers and labels, **never message
bodies or attachments**, so applicant emails (and anything else in recruiting@) cannot be read by
the platform even if its key leaked. `gmail.readonly` would expose every body. `gmail.send` can only
send; it cannot read, delete or change settings. (With `gmail.metadata` the Gmail search parameter
`q` is unavailable; the code uses the history API and label filters instead.)

## 4. Environment variables (Vercel → Project → Settings → Environment Variables)

| Variable | Value |
| --- | --- |
| `RECRUITING_GOOGLE_SERVICE_ACCOUNT` | The whole JSON key file as one value (or its base64 encoding). Production (and Preview only if Preview should really send). Mark it **Sensitive**. |
| `RECRUITING_MAILBOX` | `recruiting@tum-blockchain.com` (default if unset) |
| `CRON_SECRET` | Already set for the NFT cron; the recruiting jobs use the same secret. |
| `RECRUITING_GMAIL_API_BASE`, `RECRUITING_GOOGLE_TOKEN_URL` | Leave **unset** in Vercel (tests and local runs point them at a fake server). |

Redeploy after changing variables. Preview deployments share the production database only if you
configured them so; do not give Preview the key unless you want Preview to send real emails.

Cron jobs (Vercel Pro): `outbox`, `cv-check`, `gmail-sync` every minute, `follow-ups` hourly.

## 5. Verify with a test send

1. In the platform (as a board member with a booking link), create or pick a test application whose
   email is your own address, e.g. via "Add applicant manually" in the current semester.
2. Invite it. The side panel's Emails section should show **Sent** within seconds, and the email
   arrives from "TUM Blockchain Club <recruiting@…>" with Reply-To recruiting@.
3. Reply to it from your own mailbox. Within a minute or two the panel shows **Reply from applicant**
   (the `gmail-sync` job) and the waiting indicator switches to the board.
4. Reject or withdraw the test application afterwards (or delete it in the database).

Manual job run (for checks; replace the secret):

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://<platform-host>/api/cron/recruiting/gmail-sync
```

Common errors in the job response / logs:

| Error | Meaning |
| --- | --- |
| `not_configured` | `RECRUITING_GOOGLE_SERVICE_ACCOUNT` missing or not a service-account JSON. |
| `token exchange failed: 401 unauthorized_client` | Delegation missing, wrong client ID, or scopes differ from the two above (they must match exactly). Wait a few minutes after changes. |
| `Gmail … failed: 403 …` | Gmail API not enabled in the project, or the mailbox has no Gmail licence. |
| `Gmail … failed: 400 …` | The email itself was refused (e.g. invalid recipient); the message is marked failed at once. |

Failed sends are retried with exponential backoff (1, 2, 4 … minutes, 8 attempts); the panel shows
the error and a **Retry** button.

## 6. Rotating the key

1. Cloud console → the service account → Keys → Add key → JSON (the old key keeps working).
2. Replace `RECRUITING_GOOGLE_SERVICE_ACCOUNT` in Vercel with the new JSON and redeploy.
3. Check one job run (step 5) succeeds, then **delete the old key** in the Cloud console.

Rotate at least yearly and immediately when someone with access to the key leaves the board or the
key may have leaked. The delegation entry does not change (it is bound to the client ID, not the key).
To switch off sending completely, remove the delegation entry or delete the key.

## Local development and tests

No real Google access is needed: `node tests/helpers/fake-google.mjs 3199` starts a fake token +
Gmail API server and prints the three env lines (`RECRUITING_GOOGLE_TOKEN_URL`,
`RECRUITING_GMAIL_API_BASE`, a throwaway `RECRUITING_GOOGLE_SERVICE_ACCOUNT`) to add to the
platform's environment next to the local stack's `platform.env`. `pnpm test:recruiting:mail` runs
the engine against an isolated local stand-in and the fake server.
