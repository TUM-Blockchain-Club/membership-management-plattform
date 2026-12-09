import { expect, test } from '@playwright/test'

const SAMPLE_CSV = [
  'Submission ID,Submitted at,First name,Last name,Private email,University email,Department,Phone,University,Degree,Merch size,LinkedIn,GitHub,Telegram,Discord,Instagram,X',
  // 1. Ready Research joiner -> triggers missing research@ by-hand item + Notion university email
  'sub-ada,2027-04-10 10:00:00,Ada,Example,ada.private@example.invalid,ada.uni@tum.de,Research,+49 170 101,TU Munich,Master,S,,adaexample,,,,',
  // 2. Ready Marketing joiner with umlauts
  'sub-joerg,2027-04-10 10:05:00,Jörg,Muster,joerg.m@example.invalid,joerg.m@tum.de,Marketing,+49 170 102,TU Munich,Bachelor,M,,,,,,@joerg_x',
  // 3. Address collision (max.sample@ is seeded in fake Google)
  'sub-max,2027-04-10 10:10:00,Max,Sample,max.s@example.invalid,max.s@tum.de,Industry,+49 170 103,TU Munich,Master,L,,maxsample,,,,',
  // 4. Name collision with seeded Eva Test
  'sub-eva-dup,2027-04-10 10:15:00,Eva,Test,eva.new@example.invalid,eva.new@tum.de,Education,+49 170 104,TU Munich,PhD,M,,evanew,,,,',
  // 5. Already a member (matches seeded Eva Test email)
  'sub-eva-existing,2027-04-10 10:20:00,Eva,Test,eva.test@example.invalid,eva.test@tum.de,Research,+49 170 105,TU Munich,Master,M,,evatest,,,,',
  // 6. Bad row (missing all socials)
  'sub-bad,2027-04-10 10:25:00,No,Social,no.soc@example.invalid,no.soc@tum.de,Marketing,+49 170 106,TU Munich,Bachelor,L,,,,,,',
  // 7. Older duplicate of Ada Example -> replaced
  'sub-ada-old,2027-04-09 09:00:00,Ada,Example,ada.private@example.invalid,ada.uni@tum.de,Marketing,+49 170 101,TU Munich,Master,S,,adaold,,,,',
].join('\n')

test('full joiner funnel flow with fake services, collision resolution, re-upload, and resend password', async ({ page }) => {
  test.setTimeout(120_000)
  await page.goto('/joiners')
  await expect(page.getByRole('heading', { name: 'New Joiners' })).toBeVisible({ timeout: 15_000 })

  const uploadCsv = async () => {
    const fileInput = page.locator('input[type="file"]')
    await fileInput.setInputFiles({
      name: 'joiners-ss2027.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(SAMPLE_CSV, 'utf8'),
    })
  }

  await uploadCsv()

  // Verify initial preview states (allow time for first dev-server route compile)
  await expect(page.getByTestId('joiner-row-sub-ada')).toContainText('ada.example@tum-blockchain.com', { timeout: 15_000 })
  await expect(page.getByTestId('joiner-row-sub-ada')).toContainText('Ready')
  await expect(page.getByTestId('joiner-row-sub-joerg')).toContainText('joerg.muster@tum-blockchain.com')
  await expect(page.getByTestId('joiner-row-sub-max')).toContainText('Needs a decision')
  await expect(page.getByTestId('joiner-row-sub-eva-dup')).toContainText('Needs a decision')
  await expect(page.getByTestId('joiner-row-sub-eva-existing')).toContainText('Already a member')
  await expect(page.getByTestId('joiner-row-sub-bad')).toContainText('Cannot be used')
  await expect(page.getByTestId('joiner-row-sub-ada-old')).toContainText('Replaced')

  // Resolve Max Sample address collision by accepting suggested max.sample2
  await page
    .getByTestId('joiner-row-sub-max')
    .getByRole('button', { name: /Use max\.sample2@tum-blockchain\.com/i })
    .click()
  await expect(page.getByTestId('joiner-row-sub-max')).toContainText('Ready', { timeout: 15_000 })

  // Open confirmation dialog and verify counts (Ada, Jörg, Max = 3 accounts & 3 emails)
  await page.getByRole('button', { name: /Create 3 accounts/i }).click()
  await expect(page.getByText(/3 Google accounts will be created/i)).toBeVisible()
  await expect(page.getByText(/3 sign-in emails will be sent/i)).toBeVisible()

  // Track API responses to ensure no starting password ever appears in responses
  const apiBodies: string[] = []
  page.on('response', async (res) => {
    if (res.url().includes('/api/joiners/')) {
      apiBodies.push(await res.text().catch(() => ''))
    }
  })

  // Confirm and run sequentially
  await page.getByRole('button', { name: 'Confirm and start' }).click()

  await expect(page.getByTestId('joiner-row-sub-ada')).toContainText('Done', { timeout: 15_000 })
  await expect(page.getByTestId('joiner-row-sub-ada').getByRole('checkbox')).toBeDisabled()
  await expect(page.getByTestId('joiner-row-sub-joerg')).toContainText('Done', { timeout: 15_000 })
  await expect(page.getByTestId('joiner-row-sub-max')).toContainText('Done', { timeout: 15_000 })

  // Grouped "To do by hand" card shows real joiner name (never "Joiner"), Notion university email, and missing research@ group
  const manualCard = page.locator('div[data-slot="card"]').filter({ hasText: 'To do by hand' })
  await expect(manualCard).toBeVisible()
  await expect(manualCard).toContainText('Ada Example')
  await expect(manualCard).not.toContainText('Joiner ·')
  await expect(page.getByText('ada.uni@tum.de')).toBeVisible()
  await expect(page.getByText('research@tum-blockchain.com', { exact: true })).toBeVisible()

  // Re-upload the exact same CSV -> completed rows show Done and are untickable
  await uploadCsv()
  await expect(page.getByTestId('joiner-row-sub-ada')).toContainText('Done', { timeout: 15_000 })
  await expect(page.getByTestId('joiner-row-sub-ada').getByRole('checkbox')).toBeDisabled()
  await expect(page.getByTestId('joiner-row-sub-joerg')).toContainText('Done')
  await expect(page.getByTestId('joiner-row-sub-max')).toContainText('Done')

  // Trigger "Send new password" on Ada Example
  await page
    .getByTestId('joiner-row-sub-ada')
    .getByRole('button', { name: 'Send new password' })
    .click()
  await expect(page.getByTestId('joiner-row-sub-ada')).toContainText(
    /New starting password sent to ada\.private@example\.invalid/i,
    { timeout: 15_000 },
  )

  // Verify no password value/field exists in any API response
  for (const body of apiBodies) {
    expect(body).not.toMatch(/"(startingPassword|password|tempPassword)"\s*:/i)
  }
})
