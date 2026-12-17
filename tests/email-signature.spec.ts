import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import {
  findMatchingSendAsAlias,
  parseSignatureInput,
  renderEmailSignature,
  SignatureValidationError,
} from '@/lib/email-signature/signature'
import { classifyTokenInfo, scopeListIncludesGmailSettings } from '@/lib/email-signature/scopes'
import { classifyGmailFailure, GMAIL_FAILURE_RESPONSES } from '@/lib/email-signature/gmailErrors'

const validInput = {
  fullName: 'Nikolas Hack',
  jobDescription: 'Head of IT & Development',
  linkedinUrl: 'https://www.linkedin.com/in/nikolas-hack/',
  mobileNumber: '+49 123 4567890',
}

test('validates and normalizes signature details', () => {
  expect(
    parseSignatureInput({
      ...validInput,
      fullName: '  Nikolas Hack  ',
    }),
  ).toEqual(validInput)
})

test('rejects non-LinkedIn and malformed mobile values', () => {
  expect(() =>
    parseSignatureInput({
      ...validInput,
      linkedinUrl: 'https://example.com/profile',
    }),
  ).toThrow(SignatureValidationError)

  expect(() =>
    parseSignatureInput({
      ...validInput,
      mobileNumber: 'call me',
    }),
  ).toThrow(SignatureValidationError)
})

test('allows optional contact fields and omits their signature markup', () => {
  const input = parseSignatureInput({
    ...validInput,
    linkedinUrl: '',
    mobileNumber: '',
  })
  const html = renderEmailSignature(input, 'nikolas.hack@tum-blockchain.com')

  expect(input.linkedinUrl).toBe('')
  expect(input.mobileNumber).toBe('')
  expect(html).not.toContain('LinkedIn Profile')
  expect(html).not.toContain('Mobile:')
  expect(html).not.toContain('href="tel:')
})

test('escapes member-controlled content in generated HTML', () => {
  const html = renderEmailSignature(
    {
      ...validInput,
      fullName: '<img src=x onerror=alert(1)>',
      jobDescription: 'IT & Development',
    },
    'nikolas.hack@tum-blockchain.com',
  )

  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  expect(html).toContain('IT &amp; Development')
  expect(html).not.toContain('<img src=x onerror=alert(1)>')
  expect(html).toContain('tel:+491234567890')
})

test('only selects the Gmail alias matching the signed-in platform account', () => {
  const aliases = [
    { sendAsEmail: 'other@example.com', isPrimary: true },
    { sendAsEmail: 'Nikolas.Hack@tum-blockchain.com', isDefault: true },
  ]

  expect(findMatchingSendAsAlias(aliases, 'nikolas.hack@tum-blockchain.com')).toEqual(aliases[1])
  expect(findMatchingSendAsAlias(aliases, 'missing@tum-blockchain.com')).toBeNull()
})

test('does not persist signature form data in browser storage', () => {
  const source = readFileSync('app/(dashboard)/email-signature/_components/EmailSignaturePage.tsx', 'utf8')

  expect(source).not.toContain('sessionStorage')
  expect(source).not.toContain('localStorage')
})

test('detects whether Google granted the Gmail settings scope', () => {
  const granted =
    'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.settings.basic'
  const unticked =
    'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile'

  expect(scopeListIncludesGmailSettings(granted)).toBe(true)
  expect(scopeListIncludesGmailSettings(unticked)).toBe(false)
  expect(scopeListIncludesGmailSettings('https://www.googleapis.com/auth/gmail.settings.basic.extra')).toBe(false)

  expect(classifyTokenInfo(true, { scope: granted })).toBe('granted')
  expect(classifyTokenInfo(true, { scope: unticked })).toBe('missing')
  // Errors and malformed answers never count as a confirmed missing grant.
  expect(classifyTokenInfo(false, { error: 'invalid_token' })).toBe('unknown')
  expect(classifyTokenInfo(true, null)).toBe('unknown')
  expect(classifyTokenInfo(true, {})).toBe('unknown')
})

test('separates a disabled Gmail API from a missing or expired grant', () => {
  // Shape Google returns when the Gmail API is off in the OAuth client's project.
  const apiDisabled = {
    error: {
      code: 403,
      status: 'PERMISSION_DENIED',
      errors: [{ reason: 'accessNotConfigured' }],
      details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }],
    },
  }
  const scopeMissing = {
    error: {
      code: 403,
      status: 'PERMISSION_DENIED',
      errors: [{ reason: 'insufficientPermissions' }],
      details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
    },
  }

  const disabled = classifyGmailFailure(403, apiDisabled)
  expect(disabled.kind).toBe('api_disabled')
  expect(disabled.reasons).toEqual(['SERVICE_DISABLED', 'accessNotConfigured', 'PERMISSION_DENIED'])
  expect(GMAIL_FAILURE_RESPONSES[disabled.kind].message).toContain('Gmail API is not enabled')

  expect(classifyGmailFailure(403, scopeMissing).kind).toBe('insufficient_scope')
  expect(classifyGmailFailure(401, { error: { status: 'UNAUTHENTICATED' } }).kind).toBe('unauthenticated')
  expect(classifyGmailFailure(403, null).kind).toBe('insufficient_scope')
  expect(classifyGmailFailure(500, 'not json').kind).toBe('other')
})
