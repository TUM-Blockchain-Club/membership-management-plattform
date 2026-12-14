// Recruiting workspace end to end (E2). Runs against the local stack with the synthetic fixture;
// see playwright.recruiting.config.ts. The signed-in member (DEV_AUTH_BYPASS) needs recruiting access.
import { expect, test, type Page } from '@playwright/test'

test.describe.configure({ mode: 'serial' })

const BOOKING_LINK = 'https://cal.example.invalid/e2e-reviewer'

async function setBookingLink(page: Page, url: string | null) {
  const response = await page.request.put('/api/recruiting/booking-link', { data: { url } })
  expect(response.ok()).toBeTruthy()
}

async function openWorkspace(page: Page, query = '') {
  await page.goto(`/recruiting${query}`)
  // Scoped to <main>: until React reveals the streamed boundary, a hidden copy sits outside it.
  await expect(page.locator('main').getByTestId('applications-workspace')).toBeVisible()
}

async function pickOption(page: Page, trigger: ReturnType<Page['getByTestId']>, option: string | RegExp) {
  await trigger.click()
  await page.getByRole('option', { name: option }).click()
}

const rowNames = (page: Page) => page.getByTestId('application-row').locator('td:nth-child(2)').allInnerTexts()

test('the booking-link gate blocks the workspace until a valid link is saved', async ({ page }) => {
  await setBookingLink(page, null)
  await page.goto('/recruiting')
  const gate = page.getByTestId('booking-link-gate')
  await expect(gate).toBeVisible()
  await expect(page.getByTestId('applications-workspace').locator('xpath=ancestor::div[@inert]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(gate).toBeVisible()

  const input = gate.getByRole('textbox', { name: 'Booking link' })
  await input.fill('http://insecure.example.invalid/me')
  await gate.getByRole('button', { name: 'Save and continue' }).click()
  await expect(gate.getByText(/full https:\/\/ link/)).toBeVisible()

  await input.fill(BOOKING_LINK)
  await gate.getByRole('button', { name: 'Save and continue' }).click()
  await expect(gate).toBeHidden()
  await expect(page.getByTestId('applications-workspace').locator('xpath=ancestor::div[@inert]')).toHaveCount(0)

  // Persisted: a reload does not show the gate again.
  await openWorkspace(page)
  await expect(gate).toBeHidden()
})

test('the table renders the fixture applications', async ({ page }) => {
  await setBookingLink(page, BOOKING_LINK)
  await openWorkspace(page)
  const rows = page.getByTestId('application-row')
  await expect(rows.first()).toBeVisible()
  const count = await rows.count()
  expect(count).toBeGreaterThan(10)
  await expect(page.getByTestId('result-count')).toHaveText(`${count} of ${count} applications`)
  await expect(page.getByTestId('header-status')).toBeVisible()
  await expect(rows.first().getByText(/Needs review|Reviewed|Invited|Scheduled|Interviewed|Accepted|Rejected|Withdrawn/)).toBeVisible()
})

for (const viewport of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844 }]) {
  test(`selecting rows swaps the count row for the bulk toolbar without moving the table (${viewport.name})`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await setBookingLink(page, BOOKING_LINK)
    await openWorkspace(page)
    const table = page.getByTestId('applications-table')
    const rows = page.getByTestId('application-row')
    await expect(rows.first()).toBeVisible()
    const tableTop = async () => (await table.boundingBox())!.y

    const before = await tableTop()
    await expect(page.getByTestId('result-count')).toBeVisible()
    await expect(page.getByTestId('bulk-bar')).toHaveCount(0)

    await rows.nth(0).getByRole('checkbox').click()
    await rows.nth(1).getByRole('checkbox').click()
    const bar = page.getByRole('toolbar', { name: 'Bulk actions' })
    await expect(bar).toHaveAttribute('data-testid', 'bulk-bar')
    await expect(bar).toContainText('2 selected')
    await expect(page.getByTestId('result-count')).toHaveCount(0)
    expect(await tableTop()).toBe(before)

    await bar.getByRole('button', { name: 'Clear selection' }).click()
    await expect(page.getByTestId('bulk-bar')).toHaveCount(0)
    await expect(page.getByTestId('result-count')).toBeVisible()
    expect(await tableTop()).toBe(before)
  })
}

test('filter, sort and group change the table and round-trip through the URL', async ({ page }) => {
  await openWorkspace(page)
  const total = await page.getByTestId('application-row').count()

  // Filter: Status is Needs review.
  await page.getByTestId('filter-button').click()
  await page.getByTestId('add-filter-rule').click()
  const rule = page.getByTestId('filter-rule').first()
  await rule.getByRole('combobox', { name: 'Value' }).click()
  await page.getByRole('option', { name: 'Needs review' }).click()
  await expect(rule.getByRole('combobox', { name: 'Value' })).toHaveText('Needs review')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('result-count')).not.toHaveText(`${total} of ${total} applications`)
  const filtered = await page.getByTestId('application-row').count()
  expect(filtered).toBeGreaterThan(0)
  expect(filtered).toBeLessThan(total)
  for (const status of await page.getByTestId('application-row').locator('td:nth-child(3)').allInnerTexts()) expect(status).toBe('Needs review')
  await expect(page).toHaveURL(/vs=/)

  // Sort by name ascending from the column header menu.
  await page.getByTestId('header-name').click()
  await page.getByRole('menuitem', { name: 'Sort ascending' }).click()
  await expect(page.getByTestId('header-name').locator('xpath=..')).toHaveAttribute('aria-sort', 'ascending')
  const names = await rowNames(page)
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })))

  // Group by top department.
  await pickOption(page, page.getByTestId('group-select'), 'Top department')
  await expect(page.getByTestId('table-group').first()).toBeVisible()

  // The URL alone restores the same state.
  const url = page.url()
  await page.goto(url)
  await expect(page.getByTestId('table-group').first()).toBeVisible()
  await expect(page.getByTestId('result-count')).toHaveText(`${filtered} of ${total} applications`)

  // Quick chip narrows further; reset returns to the built-in view.
  await page.getByTestId('chip-knockout').click()
  expect(await page.getByTestId('application-row').count()).toBeLessThanOrEqual(filtered)
  await page.getByRole('button', { name: 'Reset' }).click()
  await expect(page.getByTestId('result-count')).toHaveText(`${total} of ${total} applications`)
})

test('a personal view can be saved, reopened and deleted', async ({ page }) => {
  await openWorkspace(page)
  const total = await page.getByTestId('application-row').count()
  await page.getByTestId('chip-under_2_reviews').click()
  // The chip filters asynchronously; read the count once it has applied.
  await expect(page.getByTestId('result-count')).not.toHaveText(`${total} of ${total} applications`)
  const expected = await page.getByTestId('result-count').innerText()
  const name = `E2E view ${Date.now().toString(36)}`
  await page.getByTestId('save-view').click()
  await page.getByRole('dialog').getByRole('textbox', { name: 'Name', exact: true }).fill(name)
  await page.getByRole('button', { name: 'Save view' }).last().click()
  const tab = page.getByRole('tab', { name })
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/view=[0-9a-f-]{36}/)
  await expect(page).not.toHaveURL(/vs=/)
  const viewId = new URL(page.url()).searchParams.get('view')!

  await openWorkspace(page)
  await page.getByRole('tab', { name }).click()
  await expect(page.getByTestId('result-count')).toHaveText(expected)
  await expect(page.getByTestId('chip-under_2_reviews')).toHaveAttribute('aria-pressed', 'true')

  const response = await page.request.delete(`/api/recruiting/views/${viewId}`)
  expect(response.ok()).toBeTruthy()
})

test('the board groups cards by status', async ({ page }) => {
  await openWorkspace(page)
  const total = await page.getByTestId('application-row').count()
  await page.getByTestId('layout-board').click()
  await expect(page.getByTestId('applications-board')).toBeVisible()
  await expect(page.getByTestId('board-card')).toHaveCount(total)
  for (const status of ['needs_review', 'reviewed', 'invited', 'scheduled', 'interviewed', 'accepted', 'rejected', 'withdrawn']) {
    await expect(page.getByTestId(`board-column-${status}`)).toBeVisible()
  }
  const accepted = page.getByTestId('board-column-accepted').getByTestId('board-card')
  const acceptedCount = await accepted.count()
  await expect(page.getByTestId('board-column-accepted')).toContainText(String(acceptedCount))
  await expect(page).toHaveURL(/vs=/)
})

test('the side panel opens from a row and follows j/k; Esc closes it', async ({ page }) => {
  await openWorkspace(page)
  const rows = page.getByTestId('application-row')
  const firstId = await rows.nth(0).getAttribute('data-application-id')
  const secondId = await rows.nth(1).getAttribute('data-application-id')
  await rows.nth(0).click()
  const panel = page.getByTestId('application-panel')
  await expect(panel).toHaveAttribute('data-application-id', firstId!)
  await expect(page).toHaveURL(new RegExp(`app=${firstId}`))
  await expect(panel.getByText('About you', { exact: false }).first()).toBeVisible()
  // The panel's action bar belongs to the open application, and the review section has its own tab.
  await expect(panel.getByTestId('action-bar')).toHaveAttribute('data-application-id', firstId!)
  await expect(panel.getByRole('tab', { name: /^Review/ })).toBeVisible()

  await page.keyboard.press('j')
  await expect(panel).toHaveAttribute('data-application-id', secondId!)
  await page.keyboard.press('k')
  await expect(panel).toHaveAttribute('data-application-id', firstId!)

  await panel.getByRole('tab', { name: /Notes/ }).click()
  const note = `E2E note ${Date.now().toString(36)}`
  await panel.getByTestId('note-input').fill(note)
  await panel.getByRole('button', { name: 'Add note' }).click()
  await expect(panel.getByTestId('notes-list')).toContainText(note)

  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(page).not.toHaveURL(/app=/)
})

test('an applicant can be added manually', async ({ page }) => {
  await openWorkspace(page)
  const before = await page.getByTestId('application-row').count()
  await page.getByTestId('manual-add-open').click()
  const dialog = page.getByTestId('manual-add-dialog')
  await expect(dialog).toBeVisible()
  const suffix = Date.now().toString(36)
  const name = `Manual Example ${suffix}`
  await dialog.locator('#manual-full_name').fill(name)
  await dialog.locator('#manual-email').fill(`manual.${suffix}@example.invalid`)
  await dialog.locator('#manual-linkedin_url').fill(`linkedin.com/in/manual-${suffix}`)
  await dialog.getByRole('radiogroup', { name: /located in Munich/ }).getByRole('radio', { name: 'Yes' }).click()
  await dialog.locator('#manual-university').click()
  await page.getByRole('option', { name: /Technical University of Munich/ }).click()
  await dialog.locator('#manual-subject').fill('Informatics')
  await dialog.locator('#manual-degree').click()
  await page.getByRole('option', { name: "Master's" }).click()
  await dialog.locator('#manual-semester').click()
  await page.getByRole('option', { name: '2nd semester' }).click()
  await dialog.locator('#manual-blockchain_connection').fill('Synthetic answer for the E2E test.')
  await dialog.locator('#manual-proud_projects').fill('Synthetic answer for the E2E test.')
  await dialog.locator('#manual-stand_out').fill('Synthetic answer for the E2E test.')
  await dialog.getByRole('radiogroup', { name: /hackathon/i }).getByRole('radio', { name: 'No' }).click()
  for (const department of ['Marketing', 'Legal & Finance', 'Industry', 'IT & Development', 'Web3 Talents', 'External Relations', 'Research']) {
    await dialog.getByRole('radiogroup', { name: department, exact: true }).getByRole('radio', { name: '3' }).click()
  }
  await dialog.locator('#manual-hours_per_week').fill('8')
  await dialog.locator('#manual-privacy_consent').click()

  await dialog.getByTestId('manual-add-submit').click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('application-panel')).toContainText(name)
  await expect(page.getByTestId('application-row')).toHaveCount(before + 1)
  await page.getByTestId('application-panel').getByRole('tab', { name: 'Activity' }).click()
  await expect(page.getByTestId('activity-timeline')).toContainText('Added manually')
})
