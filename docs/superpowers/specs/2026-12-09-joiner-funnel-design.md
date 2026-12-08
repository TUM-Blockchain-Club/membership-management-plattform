# New joiner funnel: design

Status: approved. Ready for implementation planning.

This repository is public. Keep real names, emails, form exports, project IDs and open access gaps out of this document, the code, the tests and the commit messages.

## Intent

Each semester the Head of IT creates every joiner's Google Workspace account by hand and then adds them to each platform one by one. The funnel replaces that with one form and one upload. Joiners fill in a Tally form at the onboarding weekend. The Head of IT exports it as a CSV and uploads it. The platform creates the club accounts and database entries, emails sign-in instructions, and grants access.

## Goals

- One form collects what the membership database asks for.
- One upload takes a joiner from form answer to working club account, database entry and access.
- Nothing is created before someone has seen the list and confirmed it.
- Uploading the same file again is safe: it finishes what is missing and repeats nothing.
- Whatever cannot be automated is shown as a short list.

## Non-goals

- Removing access, suspending or deleting accounts. The funnel only adds.
- Changing people who are already members.
- A live Tally connection, saved runs, a general task list with approvals, or scheduled checks.
- New access rules. The funnel applies the rules stored in the database.
- Profile pictures and WhatsApp groups.

## What would make it a failure

- It gives someone else's account or password to the wrong person.
- It creates two accounts or two entries for one person.
- It stores a password or the CSV, or writes either to a log.
- It stops halfway and nobody can tell who is finished.

## Approaches

| Approach | Trade-off |
| --- | --- |
| **Page, re-upload (picked by the Head of IT)** | Little to store, because the database and Google show who is finished. The CSV must be kept until everyone is done. |
| Page with saved runs | Can be reopened later, with tasks to tick off. More to build for something used twice a year, and a second copy of personal data. |
| Script on a laptop | Quickest to build. Puts powerful credentials on a laptop and must be set up again by every Head of IT. |

## What was decided

By the Head of IT:

- Built for next semester's joiners; existing members are never changed.
- One form, exported as a CSV and uploaded.
- Joiners get role Core Member and the department from the form.
- Required answers: first name, last name, private email, university email, department, phone, university, degree, merch size, and at least one social handle/profile. Area of expertise is not asked.
- Sign-in instructions go to the joiner's existing email address, with a starting password in the email. Google makes them choose their own at first sign-in. Replies go to the active President, Vice President, and Head of IT.
- A page in the platform, with re-upload, a by-hand list, and in-place corrections before each step completes.
- Tally invites go to all workspaces the Tally API key can see.
- Google Admin permissions for user creation are already in place.
- From earlier access work: Notion access uses the university email only. Only the Head of IT, President and Vice President manage access. Automatic removals stay off.

Everything else in this document is agreed design detail.

## The form

Column titles are matched exactly, ignoring case and surrounding spaces. Extra columns are ignored.

| Question | Required | Goes to |
| --- | --- | --- |
| First name | yes | `Name`, club address |
| Last name | yes | `Name`, club address |
| Private email | yes | `Private Email`; sign-in email goes here |
| University email | yes | `University Email` |
| Department (one choice) | yes | `Department` |
| Phone | yes | `Phone` |
| University | yes | `Uni` |
| Degree (Bachelor, Master, PhD, Associate, Diploma, Other) | yes | `Degree` |
| Merch size (XS to XXL) | yes | `Size Merch` |
| LinkedIn, GitHub, Telegram, Discord, Instagram, X | at least 1 | the matching columns (`X` goes to `Twitter`) |

Area of expertise is not asked in the form. Departments are the eight that members may choose themselves today. President and Vice President are never accepted from a CSV. The page and the profile form share one department list and one degree and size list.

Tally adds `Submission ID` and `Submitted at` to its exports. Both are required. The submission ID is how a later upload recognizes the same answer.

The funnel itself sets `Role` = Core Member, `Status` = Active, `TBC Email`, and `Semester Joined` (one value per upload, prefilled from the date in the form `WS2026` or `SS2027`, editable). `Name` is first and last name joined by a space.

## The page

`/joiners`, shown in the sidebar to the same people as the access overview.

```text
New joiners                                   [ Choose CSV ]
Semester joined [ SS2027 ]

3 ready · 1 needs a decision · 1 already a member

[x] Ada Example     ada.example@…      Research      Ready
                    Google groups, Tally · by hand: Notion
[x] Jörg Muster     joerg.muster@…     Marketing     Ready
[ ] Max Sample      max.sample@…       Industry      Address taken: choose another
[ ] Eva Test        —                  —             Already a member

                              [ Create 2 accounts ]
```

1. **Upload.** The file is checked as a whole. A missing required column, an unreadable file, more than 100 rows or more than 1 MB rejects it with a plain message.
2. **Preview.** Reads only. Each row shows the planned address, department, access, and one state (below). The club address, department and private email can be corrected here. Any row can be unticked, for example someone who was not accepted.
3. **Confirm.** A dialog states how many accounts will be created and how many emails will be sent.
4. **Run.** The browser sends one request per person, one after another, and shows each result as it arrives. One failure does not stop the others. Closing the page stops after the current person.
5. **Result.** For each person: account, email, access. Below it, "To do by hand", grouped by platform, with the address to invite.

| State | Meaning |
| --- | --- |
| Ready | Nothing exists yet. Ticked by default. |
| Unfinished | Started by an earlier upload. Shows what is missing. Ticked by default. |
| Done | Nothing left except by-hand work. Cannot be ticked. |
| Already a member | Found in the database, not created by the funnel. Never changed. |
| Needs a decision | Address taken, or another member has the same name. Can be ticked once resolved. |
| Cannot be used | Missing or invalid required answer. Says which one. |

## Club addresses

`first.last@` the club domain, in lower case.

- ä, ö, ü and ß become ae, oe, ue and ss. Other accents are dropped (é becomes e).
- Only the first word of the first name is used. All words of the last name are joined, and hyphens are kept.
- If nothing usable remains, for example with a non-Latin script, the operator types the address.
- An address is taken if it belongs to a Google user, alias or group, to another member, or to another row in the file. The page suggests the next free one with a number (`max.sample2`) and the operator must accept or change it. It is never assigned silently.

## Recognizing people

In this order, ignoring case in emails:

1. The submission ID is in the funnel's log: same joiner, continue where it stopped. Values stored in the database win over the CSV, but corrections made on the page are saved (see "Corrections").
2. The private or university email matches any email of an existing member. If the funnel created that member, it is the same joiner; otherwise "Already a member".
3. The name matches an existing member but no email does: "Needs a decision". The operator confirms it is a different person.

If the file holds several answers with the same private or university email, the newest counts and the others are shown as replaced.

## What happens for one person

The server repeats every check from the preview and never trusts the state sent by the browser.

1. **Database entry.** The address is checked in Google first, as a user, alias and group. Then one database function creates the member row and the log row together, or neither. It checks `can_manage_access_provisioning()` itself and records who ran it.
2. **Google account.** Created with a random password that must be changed at first sign-in, and marked with the member's ID. If the address already exists in Google, the funnel continues only when that mark matches. Otherwise it removes the address from the new entry, so nobody else's account can be linked to it, and the row becomes "Needs a decision".
3. **Email.** Sent directly afterwards, because the password exists only in memory during this request. If sending fails, the account stays and the row says "Email not sent".
4. **Access.** The stored rules decide. The funnel grants only what is missing for this one person, through the existing adapters.

| Platform the rules give the joiner | What the funnel does |
| --- | --- |
| Google groups | Adds them. Checks each group the rules name for this person, not only the adapter's managed groups. A group that does not exist goes on the by-hand list. Retries briefly, because a new account can take a moment to become usable. |
| Tally | Sends the invite to the club address for all workspaces the Tally API key can see (the adapter's default when `tally.workspace_id` is omitted, or configured workspaces if set). If Tally is not connected, puts Tally on the by-hand list. |
| Notion and all others | By-hand list. Notion uses the university email. |

A grant the engine marks as needing approval also goes on the by-hand list. `revokeAccess` is never called.

When the joiner first signs in to the platform with Google, the existing new-user trigger links the account to the entry by `TBC Email`.

### Running it again

- A finished step is skipped. Emails are never sent twice automatically.
- If the account exists but the email was not sent, the next run sets a new password and sends it.
- "Send new password" does the same on request, for a lost email.
- Both are possible only while the account carries the matching mark and nobody has ever signed in to it. After that, the password is reset in the Google Admin console.

### Corrections

Corrections to an unfinished joiner go through a permission-checked database function, which only works on entries the funnel created:

- Club address: until the Google account exists.
- Private email: until someone has signed in to the account. A new password is then sent to the corrected address, which makes the one sent earlier useless.
- Department: until access has been granted. After that it is changed in the member editor, as today.

## The email

Plain and in English, sent through the club's existing Mailgun setup from a sender on its sending domain, with open and click tracking off. Replies go to the active President, Vice President, and Head of IT club addresses (resolved from `members_main`), not to a group like `it@`, because a reply can quote the password.

```text
Subject: Your TUM Blockchain Club account

Hi Ada,

welcome to the TUM Blockchain Club! Your club account is ready.

Address:            ada.example@…
Starting password:  ••••••••••••

1. Go to https://accounts.google.com and sign in with the details above.
2. Choose your own password when Google asks.
3. Open the membership platform and sign in with Google using your club address.

Further invitations, such as Tally, arrive in your new club inbox.
Notion invitations go to your university email.

Questions? Just reply to this email.
```

"Sent" means Mailgun accepted it. The page does not track bounces.

## Data and security

- New table `joiner_log`: submission ID (unique), member ID (unique, deleted with the member), who created it and when, when the account was created, when the last email was sent and by whom. No names, emails, passwords or form answers.
- Only access managers can read it. It is written only through database functions that check the same permission.
- The permission is checked on the server before the CSV is processed and before the vault is opened, in every request.
- The CSV is held in the browser and in the request being handled. It is not stored. Passwords, form answers and email text are never logged or returned to the browser.
- The starting password is random, at least 16 characters, from a cryptographic source, without characters that are easy to confuse.
- Creating accounts needs the Google scope `admin.directory.user` (already permitted in Google Admin). Google offers no narrower one for this, and it would also allow changing and deleting accounts. Only the account client requests it; group checks keep their current scopes. The client gets no method to delete or suspend, and its password reset enforces the "never signed in" rule.
- Creating the entry does not weaken the managed-field rules for `Role`, `Department`, `Status` and `TBC Email`.

## Testing

Test-first, with made-up people and fake services only:

- CSV: quotes, line breaks in answers, byte order mark, missing columns, bad rows, repeated answers.
- Addresses: umlauts, accents, double names, hyphens, non-Latin names, every kind of collision.
- Each state, and a stop after each of the four steps followed by a second run.
- An address that exists in Google without the matching mark is never touched.
- People without permission get nothing, and the vault is not opened.
- Passwords and form answers appear in no log, response or table.
- The database functions, against an in-memory database.
- The full flow in the browser with fake services. Any switch for fake services must be impossible to turn on in production.

`pnpm lint`, `pnpm exec tsc --noEmit`, `pnpm test` and `pnpm build` must pass.

## Before the first real use

Each of these needs the Head of IT's go-ahead and is not part of building:

1. Apply the new SQL to the live database.
2. Verify the existing Google Admin console permissions allow the delegated admin to create users.
3. If 2-step verification is enforced, make sure new users get time to set it up.
4. Check how long Mailgun keeps message contents for the sending domain, because the email holds a password.
5. Create the Tally form with the questions above. Because joiners are invited to all workspaces the Tally API key can see, host the joiner form outside those shared workspaces (or restrict access after exporting) so joiners cannot read each other's answers.
6. Try it with one test person before the real list.

## Left to the builder

File layout, API shapes, the wording of small messages, retry timing, and how fake services are provided. Follow the access overview for structure and the project's own UI components. Update `docs/database/schema.md` and the access provisioning README.
