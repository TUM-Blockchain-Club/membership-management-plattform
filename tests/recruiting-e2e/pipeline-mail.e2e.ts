// Recruiting pipeline end to end with email (E9): invite → schedule → interviewed → accept and
// reject through the approval dialog, checked against the fake Mailgun server. Synthetic data only.
//
// Needs, besides what playwright.recruiting.config.ts describes:
//   RECRUITING_E2E_FAKE_MAILGUN base URL of `node tests/helpers/fake-mailgun.mjs <port>`, which the
//                               platform uses (RECRUITING_MAILGUN_API_BASE etc.)
//   RECRUITING_E2E_MAIL_CYCLE   a semester with automatic emails on (any phase: applicants are
//                               added manually)
// Without both, the file is skipped. See docs/architecture/recruiting.md ("End to end locally").
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

const FAKE_MAILGUN = process.env.RECRUITING_E2E_FAKE_MAILGUN?.replace(/\/$/, '')
const CYCLE = process.env.RECRUITING_E2E_MAIL_CYCLE
const BOOKING_LINK = 'https://cal.example.invalid/e2e-pipeline'
const DEPARTMENTS = ['Marketing', 'Legal & Finance', 'Industry', 'IT & Development', 'Web3 Talents', 'External Affairs', 'Research']

test.describe.configure({ mode: 'serial' })
// A board member abroad: interview times are entered and shown in German time regardless.
test.use({ timezoneId: 'America/New_York' })
test.skip(!FAKE_MAILGUN || !CYCLE, 'set RECRUITING_E2E_FAKE_MAILGUN and RECRUITING_E2E_MAIL_CYCLE')

type FakeSend = { id: string; to: string[]; mime: string }
type FakeMessage = FakeSend & { headers: { name: string; value: string }[]; raw: string }

/** Header block of a MIME message (continuation lines unfolded). */
function parseHeaders(mime: string) {
  const headers: { name: string; value: string }[] = []
  for (const line of mime.split(/\r\n\r\n/)[0].split(/\r\n/)) {
    if (/^[ \t]/.test(line) && headers.length) headers[headers.length - 1].value += line.replace(/^[ \t]+/, ' ')
    else if (line.indexOf(':') > 0) headers.push({ name: line.slice(0, line.indexOf(':')), value: line.slice(line.indexOf(':') + 1).trim() })
  }
  return headers
}

const header = (message: FakeMessage, name: string) => message.headers.find((item) => item.name.toLowerCase() === name)?.value ?? ''

async function sentTo(email: string): Promise<FakeMessage[]> {
  const response = await fetch(`${FAKE_MAILGUN}/__fake/messages`)
  const { messages } = (await response.json()) as { messages: FakeSend[] }
  return messages.map((message) => ({ ...message, headers: parseHeaders(message.mime), raw: message.mime }))
    .filter((message) => header(message, 'to').includes(email))
}

/** Decodes one MIME part (`text/plain` or `text/html`) of a raw message sent by the platform. */
function mimePart(raw: string, type: 'text/plain' | 'text/html'): string {
  const part = raw.split(/\r\n--[^\r\n]+\r\n/).find((chunk) => chunk.includes(`Content-Type: ${type}`))
  if (!part) return ''
  const [head, ...body] = part.split('\r\n\r\n')
  const content = body.join('\r\n\r\n').replace(/\r\n--[^\r\n]+--\s*$/, '')
  return /base64/i.test(head) ? Buffer.from(content.replace(/\s+/g, ''), 'base64').toString('utf8') : content
}

async function addApplicant(request: APIRequestContext, name: string) {
  const email = `${name.toLowerCase().replace(/\s+/g, '.')}.${Date.now().toString(36)}@example.invalid`
  const answers = {
    full_name: name, email, linkedin_url: 'https://linkedin.com/in/e2e-pipeline', in_munich: true, university: 'TUM',
    subject: 'Informatics', degree: 'Master', semester: '2', blockchain_connection: 'Synthetic answer.',
    proud_projects: 'Synthetic answer.', stand_out: 'Synthetic answer.', hackathon_before: false,
    department_ratings: Object.fromEntries(DEPARTMENTS.map((department) => [department, 3])), hours_per_week: 8,
    onboarding_available: true, privacy_consent: true,
  }
  const response = await request.post('/api/recruiting/applications/manual', { data: { cycle_id: CYCLE, answers } })
  expect(response.status(), await response.text()).toBe(201)
  const { application_id: id } = await response.json() as { application_id: string }
  return { id, email, name }
}

async function openPanel(page: Page, id: string) {
  await page.goto(`/recruiting?cycle=${CYCLE}&app=${id}`)
  await expect(page.getByTestId('application-panel')).toHaveAttribute('data-application-id', id)
  await expect(page.getByTestId('action-bar').getByRole('button').first()).toBeEnabled()
}

async function startAction(page: Page, action: string) {
  const bar = page.getByTestId('action-bar')
  const direct = bar.getByTestId(`action-${action}`)
  if (await direct.count()) return direct.first().click()
  await bar.getByTestId('action-more').click()
  await page.getByTestId(`action-${action}`).click()
}

/** Confirms the open approval dialog and checks that the sent email is exactly the preview. */
async function confirmApproval(page: Page, email: string) {
  const dialog = page.getByTestId('approval-dialog')
  await expect(dialog.getByTestId('approval-subject')).toBeVisible()
  await expect(dialog.getByTestId('approval-to')).toContainText(email)
  const subject = await dialog.getByTestId('approval-subject').innerText()
  const previewHtml = await dialog.locator('iframe').evaluate((frame) => (frame as HTMLIFrameElement).srcdoc)
  const before = (await sentTo(email)).length
  await dialog.getByTestId('approval-confirm').click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await sentTo(email)).length).toBe(before + 1)
  const sent = (await sentTo(email)).at(-1)!
  expect(header(sent, 'subject')).toBe(subject)
  const normalise = (html: string) => html.replace(/<base[^>]*>/, '').replace(/\s+/g, ' ').trim()
  expect(normalise(mimePart(sent.raw ?? '', 'text/html'))).toBe(normalise(previewHtml))
  return sent
}

test.beforeAll(async ({ request }) => {
  const response = await request.put('/api/recruiting/booking-link', { data: { url: BOOKING_LINK } })
  expect(response.ok()).toBeTruthy()
})

test('invite, schedule, interviewed and accept send the right emails', async ({ page }) => {
  const applicant = await addApplicant(page.request, 'Pipeline Accept')
  await openPanel(page, applicant.id)

  // Invite: one click, sent at once from recruiting@ with the sender's booking link.
  await startAction(page, 'invite')
  await expect.poll(async () => (await sentTo(applicant.email)).length).toBe(1)
  const [invite] = await sentTo(applicant.email)
  expect(header(invite, 'from')).toContain('recruiting@')
  expect(header(invite, 'reply-to')).toContain('recruiting@')
  // The recruiting@ group gets every email as a second envelope recipient.
  expect(invite.to).toContain('recruiting@tum-blockchain.com')
  const text = mimePart(invite.raw ?? '', 'text/plain')
  expect(text).toContain(BOOKING_LINK)
  expect(text).toContain('Pipeline')
  expect(text).not.toMatch(/\{\{/)
  await expect(page.getByTestId('application-panel').locator('header')).toContainText('Invited')
  await expect(page.getByTestId('application-panel').locator('header')).toContainText('Waiting on the applicant')

  // Schedule tomorrow 14:30 Berlin time; no email.
  await startAction(page, 'schedule')
  const schedule = page.getByTestId('schedule-dialog')
  await expect(schedule).toBeVisible()
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + 86_400_000))
  await schedule.locator('#schedule-at').click()
  const calendar = page.locator('[data-slot="popover-content"]').last()
  const day = calendar.locator(`[data-day="${tomorrow}"] button, button[data-day="${tomorrow}"]`)
  if (!(await day.count())) await calendar.getByRole('button', { name: /next/i }).click()
  await day.first().click()
  await schedule.locator('#schedule-at-time').fill('14:30')
  await schedule.getByTestId('schedule-confirm').click()
  await expect(schedule).toBeHidden()
  await expect(page.getByTestId('application-panel').locator('header')).toContainText('14:30')
  expect(await sentTo(applicant.email)).toHaveLength(1)

  await startAction(page, 'mark_interviewed')
  await expect(page.getByTestId('application-panel').locator('header')).toContainText('Interviewed')

  // Accept through the approval dialog: the sent email equals the preview.
  await startAction(page, 'accept')
  await page.getByTestId('approval-department').click()
  await page.getByRole('option', { name: 'Research' }).click()
  await confirmApproval(page, applicant.email)
  await expect(page.getByTestId('application-panel').locator('header')).toContainText('Accepted')
})

test('reject through the approval dialog sends the previewed email', async ({ page }) => {
  const applicant = await addApplicant(page.request, 'Pipeline Reject')
  await openPanel(page, applicant.id)
  await startAction(page, 'reject')
  const sent = await confirmApproval(page, applicant.email)
  expect(header(sent, 'from')).toContain('recruiting@')
  await expect(page.getByTestId('application-panel').locator('header')).toContainText('Rejected')
})
