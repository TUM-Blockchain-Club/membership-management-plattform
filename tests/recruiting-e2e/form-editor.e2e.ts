// Form editor (experiment) end to end against the local stack; see playwright.recruiting.config.ts.
// The signed-in member (DEV_AUTH_BYPASS) must be a President/VP Board Member (it creates a semester
// far in the future, edits its form, publishes it, then adds one application to freeze it).
// Synthetic data only.
import { expect, test, type Page } from '@playwright/test'
import formV2 from '../../lib/recruiting/form-v2.json'

test.describe.configure({ mode: 'serial' })

let cycleId = ''

async function createEmptySemester(page: Page) {
  // A far-future summer semester that no other test uses; retry on the rare id/date collision.
  for (let attempt = 0; attempt < 8; attempt++) {
    const year = 2050 + Math.floor(Math.random() * 49)
    const response = await page.request.post('/api/recruiting/cycles', {
      data: {
        id: `sose-${year}`,
        name: `Form editor E2E ${year}`,
        opens_at: `${year}-04-01T08:00:00Z`,
        closes_at: `${year}-04-20T21:59:00Z`,
        screening_due_at: `${year}-04-30T21:59:00Z`,
        automation_enabled: false,
      },
    })
    if (response.ok()) return `sose-${year}`
  }
  throw new Error('Could not create a semester for the form editor test')
}

async function dragFromDrawer(page: Page, component: string, below: string) {
  const source = page.getByText(component, { exact: true }).first()
  const target = page.locator(`[data-testid="editor-question"][data-key="${below}"]`)
  await target.scrollIntoViewIfNeeded()
  const from = (await source.boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 40, from.y + 10, { steps: 5 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height - 5, { steps: 25 })
  await page.waitForTimeout(200)
  await page.mouse.up()
}

const panelField = (page: Page, name: string) => page.locator(`textarea[name="${name}"], input[name="${name}"]`).filter({ visible: true }).first()

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage()
  await page.goto('/home')
  expect((await page.request.put('/api/recruiting/booking-link', { data: { url: 'https://cal.example.invalid/form-editor' } })).ok()).toBeTruthy()
  cycleId = await createEmptySemester(page)
  await page.close()
})

test('a board member rewords a core question, adds a question and publishes a new version', async ({ page }) => {
  await page.goto(`/recruiting/questions?cycle=${cycleId}`)
  await expect(page.getByTestId('questions-page')).toContainText('form version 2')
  await page.getByTestId('edit-form-button').click()
  await expect(page.getByTestId('form-editor')).toBeVisible()
  const fullName = page.locator('[data-testid="editor-question"][data-key="full_name"]')
  await expect(fullName).toBeVisible()
  await expect(page.getByTestId('form-editor-status')).toHaveText('No changes')
  await expect(page.getByTestId('form-editor-save')).toBeDisabled()

  // Core question: reword only; no delete or duplicate action, locked note in the panel.
  await fullName.click()
  await expect(page.getByText(/Core question, stored in “full_name”/).filter({ visible: true })).toBeVisible()
  await panelField(page, 'label').fill('Your full name (E2E)')
  await expect(fullName).toContainText('Your full name (E2E)')

  // New question from the drawer into step 2.
  await dragFromDrawer(page, 'Short text', 'semester')
  const added = page.locator('[data-testid="editor-question"][data-key^="q_"]')
  await expect(added).toHaveCount(1)
  await added.click()
  await panelField(page, 'label').fill('Which school did you attend? (E2E)')
  await expect(added).toContainText('Which school did you attend? (E2E)')
  await expect(page.getByTestId('form-editor-status')).toHaveText('Ready to save')
  const newKey = await added.getAttribute('data-key')
  expect(newKey).toMatch(/^q_[a-z0-9]{8}$/)

  // Preview: step 2 shows the new question.
  await page.getByTestId('form-editor-preview-tab').click()
  await page.getByTestId('form-preview').getByRole('button', { name: /^2\./ }).click()
  await expect(page.getByTestId('form-preview')).toContainText('Which school did you attend? (E2E)')
  await page.getByRole('tab', { name: 'Edit' }).click()

  // Publish.
  await page.getByTestId('form-editor-save').click()
  await page.getByTestId('form-editor-confirm').click()
  await expect(page).toHaveURL(new RegExp(`/recruiting/questions\\?cycle=${cycleId}$`))
  await expect(page.getByTestId('questions-page')).toContainText(/form version 1\d\d/)
  await expect(page.getByTestId('questions-page')).toContainText('Your full name (E2E)')
  await expect(page.getByTestId('questions-page')).toContainText('Which school did you attend? (E2E)')
  await expect(page.getByTestId('questions-page')).toContainText(newKey!)
})

async function currentFormVersion(page: Page): Promise<number> {
  const cycles = await (await page.request.get('/api/recruiting/cycles')).json()
  return cycles.cycles.find((cycle: { id: string }) => cycle.id === cycleId).form_version
}

test('the API refuses stale versions and removed core questions', async ({ page }) => {
  await page.goto('/home')
  const put = (version: number, definition: unknown) => page.request.put(`/api/recruiting/cycles/${cycleId}/form`, { data: { base_version: version, definition } })
  const stale = await put(2, formV2)
  expect(stale.status()).toBe(409)
  expect((await stale.json()).error).toBe('conflict')

  const version = await currentFormVersion(page)
  const withoutLinkedIn = { ...formV2, fields: formV2.fields.filter((field) => field.key !== 'linkedin_url') }
  const removed = await put(version, withoutLinkedIn)
  expect(removed.status()).toBe(400)
  const body = await removed.json()
  expect(body.error).toBe('invalid_payload')
  expect(body.issues.map((issue: { message: string }) => issue.message).join('\n')).toMatch(/core question .*cannot be removed/)
  expect(await currentFormVersion(page)).toBe(version)
})

test('the questions freeze once the semester has an application', async ({ page }) => {
  await page.goto('/home')
  const answers = {
    full_name: 'Erin Example', email: `form-editor-${Date.now()}@example.invalid`, linkedin_url: 'https://linkedin.example.invalid/in/erin',
    in_munich: true, university: 'TUM', subject: 'Informatics', degree: 'Bachelor', semester: '3', blockchain_connection: 'Synthetic',
    proud_projects: 'Synthetic', stand_out: 'Synthetic', hackathon_before: false,
    department_ratings: { Marketing: 1, 'Legal & Finance': 1, Industry: 1, 'IT & Development': 1, 'Web3 Talents': 1, 'External Relations': 1, Research: 1 },
    hours_per_week: 10, onboarding_available: true, privacy_consent: true,
  }
  const added = await page.request.post('/api/recruiting/applications/manual', { data: { cycle_id: cycleId, answers, cv_path: null } })
  expect(added.ok(), await added.text()).toBeTruthy()

  await page.goto(`/recruiting/questions?cycle=${cycleId}`)
  await expect(page.getByTestId('edit-form-frozen')).toBeVisible()
  await page.goto(`/recruiting/questions/edit?cycle=${cycleId}`)
  await expect(page.getByText('The questions of this semester are frozen')).toBeVisible()
  const version = await currentFormVersion(page)
  const refused = await page.request.put(`/api/recruiting/cycles/${cycleId}/form`, { data: { base_version: version, definition: {} } })
  expect(refused.status()).toBe(409)
  expect((await refused.json()).error).toBe('form_frozen')
})
