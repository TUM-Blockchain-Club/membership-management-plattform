# Recruiting: production release checklist

Everything was built and tested locally against the Supabase stand-in
(`docs/maintenance/local-stack.md`). Nothing has touched the production database, Google Workspace
or Vercel yet. Work through this list in order. Steps marked **(you)** need access that only the
board has.

## 1. Before merging

- [ ] Push `feat/recruiting` (platform) and `feat/recruiting` (website) and open pull requests into
      `main`. Review the diff; the plan is in `docs/recruiting/plan.md`, the binding decisions in
      `docs/recruiting/coordination.md`, the interfaces in `docs/recruiting/contracts.md`.
- [ ] CI is green on both pull requests (`pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test`,
      `pnpm build`). The database suites need local Postgres binaries and run outside CI:
      `pnpm test:recruiting:db`, `pnpm test:recruiting:mail`, `pnpm test:recruiting:import`.

## 2. Database (Supabase SQL editor) **(you)**

Apply in this order. Each file is idempotent (safe to run twice).

1. [ ] `supabase/recruiting.sql`: tables (applications partitioned per semester), RPCs, the
       `recruiting` admin scope, the `recruiting-cvs` storage bucket and its upload policy,
       `members_main.booking_url`, seeded email templates and form version 1.
2. [ ] `supabase/recruiting_e0_form_v2.sql`: form version 2 (onboarding question without a fixed
       date), default for new semesters.
3. [ ] `supabase/recruiting_e4_mail.sql`: email engine functions and columns.
4. [ ] `supabase/recruiting_e10_board_manage_cycles.sql`: every Board Member manages semesters
       (capability `manage_cycles`: create, edit dates, reopen outcomes, Settings page), not only
       the President/VP. Apply before deploying; re-apply whenever `supabase/recruiting.sql` is re-run.
5. [ ] Check: `select * from recruiting_public_cycle;` runs (empty is fine) and
       `select key from recruiting_email_templates;` lists 7 templates.
6. [ ] Regenerate `lib/types/database.types.ts` from the live schema if you use the Supabase type
       generator, and compare with the hand-written recruiting part.
7. [ ] Update `docs/database/schema.md` "Current live count" lines if you track them.

## 3. recruiting@ Google Group and Mailgun **(you, as Workspace admin and Mailgun owner)**

Follow `docs/maintenance/recruiting-email-setup.md`:

- [ ] `recruiting@tum-blockchain.com` is a Google Group (not a user or alias): anyone on the web can
      post, external members allowed, spam skips moderation; board members are members.
- [ ] MX records for `mg.tum-blockchain.com` → `mxa.eu.mailgun.org`, `mxb.eu.mailgun.org`.
- [ ] Mailgun route: match recipient `recruiting-inbound@mg.tum-blockchain.com` → store and notify
      `https://<platform host>/api/recruiting/mail/inbound`, stop.
- [ ] `recruiting-inbound@mg.tum-blockchain.com` added as a member of the group.

## 4. Platform environment (Vercel, Production) **(you)**

- [ ] `MAILGUN_API_KEY`, `MAILGUN_DOMAIN`, `MAILGUN_REGION`: already set for the newsletter.
- [ ] `MAILGUN_WEBHOOK_SIGNING_KEY`: Mailgun's HTTP webhook signing key (new).
- [ ] `RECRUITING_MAILBOX`: `recruiting@tum-blockchain.com` (default).
- [ ] `CRON_SECRET`: already set for the NFT cron; the recruiting crons use the same secret.
- [ ] Leave `RECRUITING_MAILGUN_API_BASE` empty (test-only). Delete any old
      `RECRUITING_GOOGLE_SERVICE_ACCOUNT`, `RECRUITING_GMAIL_API_BASE`, `RECRUITING_GOOGLE_TOKEN_URL`.
- [ ] Vercel Pro picks up the crons in `vercel.json` (outbox and cv-check every minute, follow-ups
      hourly). Check them under Settings → Cron Jobs after deploying.
- [ ] Preview deployments share the production database: the withdraw links in emails always point
      at `recruiting_settings.website_base_url` (`https://tum-blockchain.com`).

## 5. Website environment (Vercel) **(you)**

- [ ] Cloudflare Turnstile widget for `tum-blockchain.com` (and `www.`), then set
      `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. Production refuses
      applications without the secret.
- [ ] `RECRUITING_FINGERPRINT_SALT`: any long random string (used to throttle repeated submissions
      without storing IP addresses).
- [ ] Existing `SUPABASE_URL` and `SUPABASE_ANON_KEY` stay as they are.
- [ ] Privacy policy (`LINKS.privacyPolicy`) covers recruiting: what is stored, who sees it,
      processors (Supabase, Vercel, Google, Mailgun, Cloudflare). Owned by Legal & Finance.

## 6. Deploy and first use

- [ ] Deploy platform, then website.
- [ ] As a Board Member: open `/recruiting`, add your booking link when asked, choose **New semester**
      in the semester selector (or on **Settings**) and create the next semester
      (e.g. SoSe 27) with its open, close and screening dates.
- [ ] Grant the `recruiting` scope in **Admin Access** to non-board members who interview.
- [ ] Review the 7 email templates on **Templates** (they are drafts written during the build).
- [ ] Send yourself a test: create a short test semester with automation on, apply on the website
      with your own email, check the confirmation email and withdraw link, then delete the test
      application and semester in the SQL editor.

## 7. Import WiSe 26/27 (optional, for history and training)

`docs/architecture/recruiting.md` describes the importer. On a machine with `psql`:

- [ ] Write the owner mapping JSON (tracker first names → real `members_main.id`; pairs such as
      `A/B` map each name).
- [ ] Dry run: `node scripts/import-recruiting-tally.mjs --csv <export.csv> --tracker <tracker.xlsx>
      --owners <owners.json> --cycle wise-2026-27 --name "Winter semester 2026/27" --actor <President id>
      --dry-run --database-url <url>`. Expect 48 applications and the tracker's numbers.
- [ ] Run without `--dry-run`. The semester gets automation off: no emails, no follow-ups.
- [ ] When the CVs arrive: run again with `--cvs-dir <folder>` (files named `<Tally submission id>.pdf`
      or `<email>.pdf`).
- [ ] Delete the local copies of the export and tracker afterwards.

## 8. Known limitations at release

- Retention and deletion of applicant data are out of scope (handled by the club).
- AI screening, onboarding after acceptance, other cycle dates, calendar integration and
  notifications are out of scope (plan section 16).
- Reply tracking reads headers only; replies are matched by thread, then by sender address. Board
  replies are only seen when recruiting@ is in Cc ("Reply all").
- The shared `DateTimePicker` shows the browser's own clock icon next to the component's icon
  (pre-existing, also on Attendance and Coffee Chats).
