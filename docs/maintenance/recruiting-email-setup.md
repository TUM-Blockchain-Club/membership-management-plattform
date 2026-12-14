# Recruiting email: Google Group + Mailgun setup

`recruiting@tum-blockchain.com` is a **Google Group**, not a mailbox. Nobody gets an extra account:
board members are group members and see every applicant email in their own inbox (or at
groups.google.com). The platform:

- **sends** applicant emails through **Mailgun** (the account and domain `mg.tum-blockchain.com`
  the newsletter already uses), `From: TUM Blockchain Club <recruiting@tum-blockchain.com>`,
  `Reply-To: recruiting@`. The group is a hidden second recipient of every email, so the board sees
  what the platform sent.
- **notices replies** through one extra group member, a Mailgun receiving address. A Mailgun route
  stores what arrives there and notifies the platform (`POST /api/recruiting/mail/inbound`, signed).
  The platform reads **headers only** (From, To, Cc, Date, Message-ID, In-Reply-To, References),
  never bodies or attachments.

Code: `lib/server/recruiting/mail/**` (`dispatch.ts`, `mailgun.ts`, `inbound.ts`), route
`app/api/recruiting/mail/inbound/route.ts`, jobs `/api/cron/recruiting/*` (see `vercel.json`).

Until the steps below are done, nothing breaks: pipeline actions still work, emails stay `queued`
and the panel shows them as queued; the `outbox` job answers `{ ok: false, error: "not_configured" }`.

Replaces the earlier Gmail API design (licensed mailbox + service account with domain-wide
delegation); see "Why a group and Mailgun" at the end.

## 1. Google Group (Workspace admin)

1. If `recruiting@tum-blockchain.com` exists today as a **user or an alias**, remove it first (export
   anything you want to keep). A group cannot have the same address.
2. Admin console → **Directory → Groups → Create group**: name `Recruiting`, email
   `recruiting@tum-blockchain.com`, owners: the President and Vice President.
3. Access settings of the group (Admin console → the group → Access settings, or
   groups.google.com → the group → Group settings):
   - **Who can post**: *Anyone on the web* (applicants must be able to write to it).
   - **Who can view conversations**: *Group members*.
   - **Who can view members**: *Group managers*.
   - **Allow external members**: *On* (needed for the Mailgun address in step 1.5).
   - **Spam message handling**: *Skip the moderation queue and post to the group* (otherwise an
     applicant reply can be held and nobody sees it). **Message moderation**: *No moderation*.
   - Optional: *Enable additional Google Groups features* → **Collaborative inbox**, so a reply can
     be assigned to someone and marked as done.
   If an option is greyed out: Admin console → Apps → Google Workspace → Groups for Business →
   Sharing settings → allow group owners to let anyone post and to add external members.
4. **Members**: the board (and non-board interviewers if they should read along). Each member
   picks their own delivery in the group (*Each email* recommended during recruiting).
5. **Add the Mailgun receiving address as a member** (Admin console → the group → Add members, so
   no invitation has to be accepted): `recruiting-inbound@mg.tum-blockchain.com`, delivery
   *Each email*. Do this **after** step 2, otherwise Google's mail to it bounces.

## 2. Mailgun (Mailgun account owner)

The domain `mg.tum-blockchain.com` (EU region) is already verified for sending by the newsletter.

1. **Receiving**: in your DNS, add MX records for the subdomain `mg.tum-blockchain.com` (not for
   `tum-blockchain.com`, which stays with Google): `mxa.eu.mailgun.org` and `mxb.eu.mailgun.org`,
   priority 10 each. Mailgun → Domains → `mg.tum-blockchain.com` → DNS records shows them as
   verified after a few minutes. Check that your Mailgun plan includes inbound routes.
2. **Route**: Mailgun → Receiving → Routes → *Create route*:
   - Expression type *Match recipient*: `recruiting-inbound@mg.tum-blockchain.com`
   - Action *Store and notify*: `https://<production platform host>/api/recruiting/mail/inbound`
   - *Stop* checked, priority `0`, description "Recruiting group → platform".
   Store-and-notify (not forward) keeps attachments out of the request; Mailgun keeps the stored
   copy for about 3 days.
3. **Webhook signing key**: Mailgun → Settings → API security → *HTTP webhook signing key*. Copy it
   for step 3.
4. **API key**: the platform uses the newsletter's `MAILGUN_API_KEY`. It must be allowed to send and
   to read events (the newsletter's delivery status already reads events with it).
5. **Sender alignment**: the emails say `From: …@tum-blockchain.com` and are DKIM-signed by
   `mg.tum-blockchain.com`. That passes DMARC with relaxed alignment (the default). If the DMARC
   record of `tum-blockchain.com` has `adkim=s`, the emails will fail DMARC: change it to relaxed.

## 3. Environment variables (Vercel → platform project → Settings → Environment Variables)

| Variable | Value |
| --- | --- |
| `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_REGION` | Already set for the newsletter (`mg.tum-blockchain.com`, `eu`). Nothing to do. |
| `MAILGUN_WEBHOOK_SIGNING_KEY` | **New**: the signing key from step 2.3. Production. Mark it Sensitive. |
| `RECRUITING_MAILBOX` | `recruiting@tum-blockchain.com` (the default if unset). |
| `CRON_SECRET` | Already set for the NFT cron; the recruiting jobs use the same secret. |
| `RECRUITING_MAILGUN_API_BASE` | Leave **unset** (tests point it at a fake server). |
| `RECRUITING_GOOGLE_SERVICE_ACCOUNT`, `RECRUITING_GMAIL_API_BASE`, `RECRUITING_GOOGLE_TOKEN_URL` | No longer used: delete them if they were ever set. |

Redeploy after changing variables. Preview deployments use the production database. If Preview has
`MAILGUN_API_KEY` (for the newsletter), a pipeline action on Preview sends a real email, exactly as
on production. The cron jobs run only on production.

Cron jobs (Vercel Pro): `outbox` and `cv-check` every minute, `follow-ups` hourly. Replies need no
cron: they arrive by webhook.

## 4. How the board works with it

- Applicant emails and replies arrive in the group: in your inbox if you chose *Each email*, and at
  `https://groups.google.com/a/tum-blockchain.com/g/recruiting`. The side panel's
  **Open in Google Groups** searches the group for that applicant.
- To answer an applicant, reply **from your @tum-blockchain.com address with "Reply all"** so
  `recruiting@` stays in Cc. The group (everyone else) sees your answer, and the platform records
  it as a board reply ("Waiting on the applicant"). A reply sent only to the applicant (for example
  Google Groups' *Reply to author*) is invisible to both.
- Optional: in Gmail → Settings → Accounts → *Send mail as*, add `recruiting@tum-blockchain.com`
  so your answers come from the club address. Keep `recruiting@` in Cc.
- Emails the platform sends also land in the group (hidden copy). They are recognised by their
  `X-TBC-Recruiting-Message` header and not recorded twice.

## 5. Verify with a test send

1. In the platform (as a board member with a booking link), add a test application with your own
   private email in a semester with automatic emails on ("Add applicant manually").
2. Invite it. The side panel's Emails section shows **Sent** within seconds; the email arrives from
   "TUM Blockchain Club <recruiting@…>", and a copy appears in the group.
3. Reply from your private mailbox. Within seconds the panel shows **Reply from applicant** and the
   waiting indicator switches to the board. Mailgun → Receiving → Logs shows the route ran.
4. Reply all from your club address: the panel shows **Reply from the board**.
5. Reject or withdraw the test application afterwards (or delete it in the database).

Manual outbox run (for checks; replace the secret):

```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://<platform-host>/api/cron/recruiting/outbox
```

Common errors:

| Where | Error | Meaning |
| --- | --- | --- |
| outbox / panel | `not_configured` | `MAILGUN_API_KEY` missing, or `MAILGUN_DOMAIN` invalid. |
| outbox / panel | `Mailgun /messages.mime failed: 401 …` | Wrong API key or region (`MAILGUN_REGION=eu` for the EU domain). |
| outbox / panel | `Mailgun /messages.mime failed: 400 …` | The email itself was refused (e.g. invalid recipient); the message is marked failed at once. |
| Mailgun route log | `503` | `MAILGUN_WEBHOOK_SIGNING_KEY` not set on the platform. Mailgun retries for hours, so set it and nothing is lost. |
| Mailgun route log | `406` | Signature check failed (wrong signing key) or not a Mailgun notification. Not retried. |
| Panel shows no reply | | The applicant wrote to someone directly instead of recruiting@, the board member did not "Reply all", or the Mailgun address is not a group member / the MX records are missing. |

Failed sends are retried with exponential backoff (1, 2, 4 … minutes, 8 attempts); the panel shows
the error and a **Retry** button.

## 6. Rotating keys

- **Signing key**: rotate it in Mailgun, update `MAILGUN_WEBHOOK_SIGNING_KEY` and redeploy right
  away. Notifications signed with the old key during the gap are refused with 406 (not retried):
  do it outside recruiting season or check the panel afterwards.
- **API key**: shared with the newsletter; rotate both together.

Rotate when someone with access leaves the board or a key may have leaked. To switch off sending
completely, remove `MAILGUN_API_KEY` from the platform (the newsletter would stop too) or turn
automatic emails off per semester in the recruiting settings.

## Why a group and Mailgun

- No licensed `recruiting@` user and no shared password: everyone uses their own account, and
  access is group membership (added and removed like any other group).
- The Gmail API cannot send from or read a group, so the earlier service-account design does not
  apply. Mailgun is already a processor for the newsletter; nothing new is added for sending.
- The platform still reads headers only. Bodies pass through Mailgun's route (stored there for about
  3 days) but are never sent on to, stored or logged by the platform.
- Tradeoff: board replies are only seen when `recruiting@` is in Cc ("Reply all"); with the Gmail
  mailbox, every reply written from it was seen.

The database keeps its original column names: `recruiting_messages.gmail_message_id` and
`gmail_thread_id` now hold the RFC Message-ID and the thread's first Message-ID.
`recruiting_gmail_sync` is no longer used.

## Local development and tests

No real Mailgun access is needed: `node tests/helpers/fake-mailgun.mjs 3199` starts a fake Mailgun
API and prints the env lines (`RECRUITING_MAILGUN_API_BASE`, `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`,
`MAILGUN_WEBHOOK_SIGNING_KEY`) to add next to the local stack's `platform.env`.
`pnpm test:recruiting:mail` runs the engine against an isolated local stand-in and the fake server,
including signed inbound notifications.
