# Recruiting email with single-account Gmail OAuth

The platform uses Gmail as `recruiting-user@tum-blockchain.com`. The public
`recruiting@tum-blockchain.com` Google Group is the verified From and Reply-To
address. Automated messages go only to the applicant. Group members receive replies
sent to recruiting@. Review outgoing messages on the applicant’s Email tab.
The newsletter continues using Mailgun. Member signature OAuth and Directory
delegation are independent. No Gmail permissions need to be added to Directory delegation.

## Workspace setup

1. Keep group conversations private to authorized recruiters. Allow external applicants
   to post. Review who can read the archive before adding members, since replies can include
   applicant data and quoted correspondence.
2. Add the dedicated user and recruiters with **Each email** delivery. In the dedicated
   Gmail account, open Settings → Accounts → Send mail as. Add and verify the group
   address and set its Reply-To to the group. Each recruiter who wants the same From
   address in Gmail must verify their own alias.
3. For a manual response, use Reply all, check the applicant is in To, and keep the
   group in Cc. The platform only sees messages delivered to the dedicated mailbox.
4. In an organization-owned Google Cloud project with an Internal OAuth audience,
   enable Gmail API. Under Google Auth Platform → Data Access, add
   `https://www.googleapis.com/auth/gmail.send` and
   `https://www.googleapis.com/auth/gmail.metadata`. Create a Desktop app
   OAuth client under Clients and download the JSON outside the repository.

## Authorize and release

Run the following command on the Mac where you will complete consent.

```sh
pnpm exec node scripts/recruiting-gmail-oauth.mjs "/path/to/client_secret.json"
```

Open the printed link within ten minutes. Sign in as the dedicated user and consent
to both permissions. The script uses PKCE and a one-time state on a random loopback
port. It checks the Gmail profile and scopes and writes a private temporary file.
Never share the file, the callback URL or token in chat or logs.

Store the file contents as a single Sensitive variable `RECRUITING_GMAIL_OAUTH_JSON`
in the membership platform's Vercel Production environment. Delete the temporary
file after import. Keep the client download in secure storage. Repeat authorization
and replace the variable if access is revoked. Redeploy after updating the variable.

## Immediate confirmations

Set the same server-only `RECRUITING_DISPATCH_SECRET` (generate with `openssl rand -hex 32`)
in the website and platform for Production. Use a different pair for the two
`feat/recruiting` previews. Deploy the platform first. After a successful application
or withdrawal the website asks `POST /api/recruiting/confirmations` to dispatch the
matching outbox row. The endpoint accepts no recipient or email content. The same
atomic claim is used by the Production cron, so retries can recover from an
unavailable service without resending a completed confirmation.

Only the platform's `feat/recruiting` Preview should have a separate consent grant in
`RECRUITING_PREVIEW_GMAIL_JSON` and one consenting test address in
`RECRUITING_PREVIEW_RECIPIENT`. Check both application and message addresses before
dispatch. Preview withdrawal links use the stable website branch alias. Preview
has no batch sender, reply sync or scheduled retry. Remove the Preview variables
and redeploy when testing ends. The shared database can contain queued test mail
that Production will pick up. Review it before launch.

Before rollout, review existing queued messages and the group membership. Verify
`supabase/recruiting_e4_mail.sql` and the later recruiting migrations are in place.
No new migration is needed for OAuth. Keep the existing `CRON_SECRET`.
Verify the three per-minute jobs (outbox, cv-check, gmail-sync), hourly follow-ups
and daily NFT reconciliation. The first sync sets the history cursor to the present.
Check earlier replies manually before enabling automation for an existing cycle.

With an authorized test recipient, verify the actual sender in the delivered message,
the applicant-only recipient list, and an applicant reply to the group. After the next sync, check the reply time,
cleared reminder and absence of duplicate entries. Gmail profile validation confirms
the authorized account. Alias settings require separate verification in Gmail.

## Operations

Gmail history sync reads selected metadata only. The platform skips its own sent messages,
drafts, trash and spam. The sender and Gmail thread identify the application.
A sync error, pending backlog or last success older than three minutes blocks follow-ups.
Watch `recruiting_gmail_sync.last_error` and `synced_at`. On `history_expired`, pause
automation and reconcile replies since the last successful sync. Only then reset the
singleton history_id to NULL, let sync initialize, verify new replies and resume.
If necessary, remove the OAuth variable and redeploy to pause recruiting sends.
Revoke the grant in the dedicated Google account to stop future token refreshes.

## Local verification

`pnpm test:recruiting:mail` uses a private local PostgreSQL stand-in and a fake Gmail
server. For interactive testing run `pnpm exec node tests/helpers/fake-google.mjs 3199`
and set `RECRUITING_FAKE_GMAIL_PORT=3199` in the local platform process. This mode
always uses dummy credentials and a loopback endpoint. It is disabled on Vercel.
