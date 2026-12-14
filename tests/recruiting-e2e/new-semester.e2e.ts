// "New semester" in the semester selector and the Settings tab (capability `manage_cycles`, every
// Board Member). Runs against the local stack
// like the rest of this suite (playwright.recruiting.config.ts), but signs in seeded members with
// real local sessions (`pnpm local:session`), which take precedence over DEV_AUTH_BYPASS:
//   - Chris Muster: Board Member (Marketing), not President/VP: sees the entry and the Settings tab
//     and creates a semester.
//   - Jule Exempel: Core Member with the non-board `recruiting` scope: sees neither.
// The runner needs the same LOCAL_STACK_DIR / LOCAL_STACK_PORT_BASE as the stack the dev server
// uses. The created semester and the granted scope are removed again afterwards. Synthetic data only.
import { execFileSync } from 'node:child_process'
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test'
import { cycleIdFor, cycleNameFor, suggestNextSeason } from '../../app/dashboard/tabs/recruiting/cycles/cycleForm'

const PRESIDENT_EMAIL = 'alex.example@tum-blockchain.example'
const BOARD_EMAIL = 'chris.muster@tum-blockchain.example'
const DELEGATE = { id: 10, email: 'jule.exempel@tum-blockchain.example' }

test.describe.configure({ mode: 'serial' })

const stack = (...args: string[]) => execFileSync('node', ['scripts/local-stack/stack.mjs', ...args], { encoding: 'utf8' }).trim()

/** `Cookie` header value with a real local session (chunked like @supabase/ssr). */
const sessionCookie = (email: string) => stack('session', email)

async function signIn(context: BrowserContext, baseURL: string, email: string) {
  const cookies = sessionCookie(email).split('; ').map((pair) => {
    const index = pair.indexOf('=')
    return { name: pair.slice(0, index), value: pair.slice(index + 1), url: baseURL }
  })
  await context.addCookies(cookies)
}

async function setBookingLink(page: Page) {
  const response = await page.request.put('/api/recruiting/booking-link', { data: { url: 'https://cal.example.invalid/e2e-new-semester' } })
  expect(response.ok(), await response.text()).toBeTruthy()
}

type CycleRow = { id: string; name: string; closes_at: string }

const berlinDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(date)

/** Picks a day in the dialog's date picker, paging the calendar forward as needed. */
async function pickDay(page: Page, pickerId: string, day: string) {
  await page.locator(`#${pickerId}`).click()
  const calendar = page.locator('[data-slot="popover-content"]').last()
  const cell = calendar.locator(`[data-day="${day}"] button, button[data-day="${day}"]`)
  for (let step = 0; step < 120 && !(await cell.count()); step++) {
    await calendar.getByRole('button', { name: /next/i }).click()
  }
  await cell.first().click()
  await page.keyboard.press('Escape')
  await expect(calendar).toBeHidden()
}

let president: APIRequestContext
let createdId: string | null = null

test.beforeAll(async ({ playwright }, testInfo) => {
  const baseURL = testInfo.project.use.baseURL!
  president = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Cookie: sessionCookie(PRESIDENT_EMAIL) } })
  const granted = await president.patch('/api/admin-access', { data: { memberId: DELEGATE.id, scope: 'recruiting', enabled: true } })
  expect(granted.ok(), await granted.text()).toBeTruthy()
})

test.afterAll(async () => {
  await president?.patch('/api/admin-access', { data: { memberId: DELEGATE.id, scope: 'recruiting', enabled: false } })
  await president?.dispose()
  if (createdId && /^(wise|sose)-[0-9]{4}(-[0-9]{2})?$/.test(createdId)) {
    // No delete API on purpose; remove the test semester and its (empty) partition directly. Detach
    // first so the child tables' foreign keys to recruiting_applications stay intact.
    const partition = `public.recruiting_applications_${createdId.replace(/-/g, '_')}`
    stack('psql', '-v', 'ON_ERROR_STOP=1', '-c', [
      `alter table public.recruiting_applications detach partition ${partition};`,
      `drop table ${partition};`,
      `delete from public.recruiting_cycles where id = '${createdId}';`,
    ].join(' '))
  }
})

test('a recruiting-scope member who is not on the board sees neither "New semester" nor Settings', async ({ page, context, baseURL }) => {
  await signIn(context, baseURL!, DELEGATE.email)
  await setBookingLink(page)
  await page.goto('/recruiting')
  await expect(page.getByRole('navigation', { name: 'Recruiting' }).getByRole('link', { name: 'Applications' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Recruiting' }).getByRole('link', { name: 'Settings' })).toHaveCount(0)
  const select = page.getByTestId('semester-select')
  await expect(select).toBeVisible()
  await select.click()
  await expect(page.getByRole('option').first()).toBeVisible()
  await expect(page.getByRole('option', { name: 'New semester' })).toHaveCount(0)
  await page.keyboard.press('Escape')

  // The API refuses as well.
  const refused = await page.request.post('/api/recruiting/cycles', {
    data: { id: 'sose-2099', opens_at: '2099-03-01T08:00:00Z', closes_at: '2099-03-15T22:59:00Z', screening_due_at: '2099-03-25T22:59:00Z' },
  })
  expect(refused.status()).toBe(403)
  const cycles = (await (await page.request.get('/api/recruiting/cycles')).json() as { cycles: CycleRow[] }).cycles
  const editRefused = await page.request.patch(`/api/recruiting/cycles/${cycles[0].id}`, {
    data: { opens_at: '2099-03-01T08:00:00Z', closes_at: '2099-03-15T22:59:00Z', screening_due_at: '2099-03-25T22:59:00Z' },
  })
  expect(editRefused.status()).toBe(403)
  await page.goto('/recruiting/settings')
  await expect(page.getByText('Only Board Members can manage semesters')).toBeVisible()
})

test('a Board Member who is not President/VP creates the next semester from the selector', async ({ page, context, baseURL }) => {
  await signIn(context, baseURL!, BOARD_EMAIL)
  await setBookingLink(page)

  const listed = await page.request.get('/api/recruiting/cycles')
  expect(listed.ok()).toBeTruthy()
  const { cycles } = await listed.json() as { cycles: CycleRow[] }
  const next = suggestNextSeason(cycles.map((cycle) => cycle.id))
  const expectedId = cycleIdFor(next.season, next.year)
  const expectedName = cycleNameFor(next.season, next.year)
  expect(expectedName).toMatch(/^(SoSe \d{2}|WiSe \d{2}\/\d{2})$/)

  // Dates in a month after every existing application window, so nothing overlaps.
  const latest = Math.max(Date.now(), ...cycles.map((cycle) => Date.parse(cycle.closes_at)))
  const month = new Date(latest)
  month.setUTCDate(1)
  month.setUTCMonth(month.getUTCMonth() + 2)
  const day = (n: number) => berlinDay(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), n, 12)))

  await page.goto('/recruiting?app=stale-panel')
  // Every Board Member has the Settings tab and its semester list, not only the President/VP.
  const settingsTab = page.getByRole('navigation', { name: 'Recruiting' }).getByRole('link', { name: 'Settings' })
  await expect(settingsTab).toBeVisible()

  // Keyboard: open the selector, jump to the last entry, choose it.
  const select = page.getByTestId('semester-select')
  await select.focus()
  await page.keyboard.press('Enter')
  const option = page.getByRole('option', { name: 'New semester' })
  await expect(option).toBeVisible()
  await page.keyboard.press('End')
  await expect(option).toBeFocused()
  await page.keyboard.press('Enter')

  const dialog = page.getByTestId('cycle-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('heading', { name: 'New semester' })).toBeVisible()
  // The name follows the pattern and cannot be typed.
  const name = dialog.getByRole('textbox', { name: 'Name' })
  await expect(name).toHaveValue(expectedName)
  await expect(name).toHaveAttribute('readonly', '')
  await expect(dialog.getByText(expectedId, { exact: true })).toBeVisible()

  await pickDay(page, 'cycle-opens_at', day(5))
  await pickDay(page, 'cycle-closes_at', day(15))
  await pickDay(page, 'cycle-screening_due_at', day(25))
  await dialog.getByRole('button', { name: 'Create semester' }).click()
  await expect(dialog).toBeHidden()
  createdId = expectedId

  await expect(page).toHaveURL(new RegExp(`[?&]cycle=${expectedId}(&|$)`))
  await expect(page).not.toHaveURL(/[?&]app=/)
  await expect(select).toContainText(expectedName)

  const created = (await (await page.request.get('/api/recruiting/cycles')).json() as { cycles: CycleRow[] }).cycles.find((cycle) => cycle.id === expectedId)
  expect(created?.name).toBe(expectedName)

  await settingsTab.click()
  await expect(page).toHaveURL(/\/recruiting\/settings/)
  await expect(page.getByRole('heading', { name: 'Semesters' })).toBeVisible()
  await expect(page.getByRole('button', { name: `Edit dates of ${expectedName}` })).toBeVisible()
  await expect(page.getByText('Only Board Members can manage semesters')).toHaveCount(0)

  // Normal Member View hides the board tools: the recruiting workspace, selector and entry included.
  await page.getByRole('button', { name: /^Account menu for/ }).click()
  await page.getByRole('menuitemcheckbox', { name: 'Normal Member View' }).click()
  await page.keyboard.press('Escape')
  await expect(select).toBeHidden()
  await expect(page.getByRole('option', { name: 'New semester' })).toHaveCount(0)
})
