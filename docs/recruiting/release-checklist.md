# Recruiting release checklist

Updated 14 December 2026. Both feature branches remain unmerged. SoSe 27 is a test
semester on the shared database. Automation is enabled there. Use only consenting
test addresses and inspect the queue before enabling production dispatch.

## Completed

- [x] Applied the base recruiting, form v2, mail, go-live, board-management, form editor
      and CV migrations to Member Platform. Reapply the later migrations in numeric order
      if the base migration is rerun. See `docs/database/schema.md`.
- [x] Imported WiSe 26/27 with automation off. Verified 48 applications and 48 private PDFs.
- [x] Reviewed all seven email templates and completed interviewer permissions (board confirmation).
- [x] Verified all five cron schedules (board confirmation).
- [x] Verified recruiting-user@ OAuth scopes and the recruiting@ group alias. A separate Preview grant
      is restricted by the app to one test recipient on the recruiting branch. See `docs/maintenance/recruiting-email-setup.md`.
- [x] Configured Invisible Turnstile, site and secret keys, and fingerprint salt for the
      website. Preview uses test keys. Only the final application step loads the widget.
- [x] Added the website privacy policy and recruiting disclosure at `/privacy-policy`.
- [x] Verified the withdrawal base URL in `recruiting_settings` is `https://tum-blockchain.com`.

## Before the real intake

- [ ] Have Legal & Finance review the recruiting and Turnstile text, the existing Strapi
      description and the policy's 180-day effective-date clause.
- [ ] Test a new upload on Preview. In the application’s CV tab select **Prepare PDF**.
      This checks only that file. Scheduled jobs run on the production deployment.
- [ ] When approved, review CI and release the platform before the website. Follow each
      repository's production branch rules. Keep Preview-only changes separate.
- [x] Confirmed the test message reached Yahoo. Subsequent automated emails go to
      applicants only. Preview uses a single designated test address.
- [ ] Review test messages in the shared queue before rollout. Verify automatic production
      dispatch, applicant-only delivery, replies to the group, the withdrawal link, Gmail sync and cancellation on reply.
- [ ] Confirm real intake dates and automation. Collect booking links when the round opens.
      Reviewers can defer adding a link while testing. Invite and accept still require it.

## Known limitations at release

- Retention and deletion of applicant data are out of scope (handled by the club).
- AI screening, onboarding after acceptance, other cycle dates, calendar integration and
  notifications are out of scope (plan section 16).
- Reply tracking reads headers only; replies are matched by thread, then by sender address. Board
  replies are only seen when recruiting@ is in Cc ("Reply all").
- The shared `DateTimePicker` shows the browser's own clock icon next to the component's icon
  (pre-existing, also on Attendance and Coffee Chats).
