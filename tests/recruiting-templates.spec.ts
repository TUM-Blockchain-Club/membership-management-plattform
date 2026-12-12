import { expect, test } from '@playwright/test'

import { RECRUITING_TEMPLATE_KEYS } from '../lib/recruiting/constants'
import { RECRUITING_SAMPLE_VARIABLES } from '../lib/recruiting/templateDefinitions'
import { findMissingVariables, renderEmail, safeHttpUrl } from '../lib/recruiting/templates'

const vars = { ...RECRUITING_SAMPLE_VARIABLES }
const body = (html: string) => html.slice(html.indexOf('border-top: 4px solid'), html.lastIndexOf('Reply to this email'))

test('fills variables with spaces inside braces and renders Markdown with line breaks', () => {
  const email = renderEmail(
    { subject: 'Hello {{ first_name }}, {{cycle_name}}', body_md: 'Hi {{ first_name }},\nline two\n\n**Bold** and *em*\n\n- one\n- two' },
    vars,
  )
  expect(email.subject).toBe('Hello Alex, Summer semester 2027')
  expect(email.html).toContain('Hi Alex,<br')
  expect(email.html).toMatch(/<strong>Bold<\/strong>/)
  expect(email.html).toMatch(/<em>em<\/em>/)
  expect(email.html).toMatch(/<ul style="[^"]+">/)
  expect(email.html).toMatch(/<p style="[^"]+">/)
  expect(email.text).toBe('Hi Alex,\nline two\n\n**Bold** and *em*\n\n- one\n- two')
  expect(email.unknownVariables).toEqual([])
  expect(email.missingVariables).toEqual([])
})

test('wraps the body in a branded light layout with inline styles', () => {
  const email = renderEmail({ subject: 'S <x>', body_md: 'Body' }, vars)
  expect(email.html.startsWith('<!DOCTYPE html>')).toBe(true)
  expect(email.html).toContain('<title>S &lt;x&gt;</title>')
  expect(email.html).toContain('background-color: #f4f5f7')
  expect(email.html).toContain('max-width: 600px')
  expect(email.html).toContain('TUM Blockchain Club')
  expect(email.html).not.toContain('<style')
  expect(email.html).not.toContain('<script')
})

test('variable values are escaped and never interpreted as Markdown or HTML', () => {
  const hostile = {
    ...vars,
    first_name: '<img src=x onerror=alert(1)>',
    full_name: '[click](javascript:alert(1)) **bold** <script>alert(1)</script>',
    sender_name: '"><a href="https://evil.example">x</a>',
    sender_role: '{{booking_link}}',
  }
  const email = renderEmail(
    { subject: 'Hi {{first_name}}', body_md: 'Hi {{first_name}}\n\n{{full_name}}\n\n[{{sender_name}}](https://ok.example)\n\n{{sender_role}}' },
    hostile,
  )
  const html = body(email.html)
  expect(html).not.toContain('<img')
  expect(html).not.toContain('<script')
  expect(html).not.toMatch(/href="javascript/i)
  expect(html).toContain('[click](javascript:alert(1))')
  expect(html).not.toContain('<strong>bold')
  expect(html).not.toContain('href="https://evil.example"')
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  expect(html).toContain('**bold**')
  // A value that looks like a variable is not substituted again.
  expect(html).toContain('{{booking_link}}')
  expect(html).not.toContain(RECRUITING_SAMPLE_VARIABLES.booking_link)
  expect(email.subject).toBe('Hi <img src=x onerror=alert(1)>')
})

test('raw HTML and dangerous links in the template are neutralised', () => {
  const email = renderEmail({
    subject: 'Line\r\nBcc: victim@example.invalid',
    body_md: [
      '<script>alert(1)</script>',
      '<b onclick="x">bold</b> <iframe src="https://evil.example"></iframe>',
      '[js](javascript:alert(1)) [data](data:text/html;base64,PHNjcmlwdD4=) [vb](vbscript:x) [ok](https://ok.example/a?b=1&c=2)',
      '![tracker](https://evil.example/pixel.png)',
      '<https://auto.example/x> mail me: someone@example.invalid',
    ].join('\n\n'),
  }, vars)
  const html = body(email.html)
  expect(html).not.toMatch(/<script|<iframe|<b[ >]|onclick="x"|<img/)
  expect(html).toContain('&lt;script&gt;')
  expect(html).not.toContain('javascript:')
  expect(html).not.toContain('data:text/html')
  expect(html).not.toContain('vbscript:')
  expect(html).toContain('href="https://ok.example/a?b=1&amp;c=2"')
  expect(html).toContain('href="https://auto.example/x"')
  expect(html).toContain('href="mailto:someone@example.invalid"')
  expect(html).toContain('tracker')
  expect(email.subject).toBe('Line Bcc: victim@example.invalid')
  expect(email.subject).not.toMatch(/[\r\n]/)
})

test('URL variables: links in Markdown and bare, only http(s), encoded for attributes', () => {
  const template = { subject: 'x', body_md: 'Book: {{booking_link}}\n\n[withdraw my application]({{ withdraw_link }})' }
  const ok = renderEmail(template, { ...vars, booking_link: 'https://cal.example.invalid/säm?a=1&b=2', withdraw_link: 'https://www.example.invalid/w?token=abc' })
  const html = body(ok.html)
  expect(html).toContain('href="https://cal.example.invalid/s%C3%A4m?a=1&amp;b=2"')
  expect(html).toContain('<a href="https://www.example.invalid/w?token=abc"')
  expect(html).toMatch(/>withdraw my application<\/a>/)
  expect(ok.invalidUrlVariables).toEqual([])

  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'https://x.example/"onmouseover="alert(1)', 'ftp://x.example', '//evil.example', 'https://user:pw@x.example']) {
    const rendered = renderEmail(template, { ...vars, booking_link: bad, withdraw_link: bad })
    const out = body(rendered.html)
    expect(out).not.toContain('href="javascript')
    expect(out).not.toContain('href="data:')
    expect(out).not.toContain('onmouseover="')
    expect(out).not.toMatch(/<a [^>]*href="(?!https?:)/)
    expect(rendered.invalidUrlVariables.sort()).toEqual(['booking_link', 'withdraw_link'])
    // The link text survives without a link.
    expect(out).toContain('withdraw my application')
    expect(out).not.toMatch(/<a [^>]*>withdraw my application/)
  }
  // Non-URL variables never become hrefs.
  const notUrl = body(renderEmail({ subject: 'x', body_md: '[name]({{first_name}})' }, { ...vars, first_name: 'https://evil.example' }).html)
  expect(notUrl).not.toContain('href=')
  expect(notUrl).toContain('name')
})

test('unknown and missing variables stay visible and are reported', () => {
  const email = renderEmail(
    { subject: 'Hi {{ nickname }}', body_md: 'Hi {{nickname}} {{first_name}} [book]({{booking_link}}) {{ cycle_name }}' },
    { first_name: 'Alex' },
  )
  expect(email.subject).toBe('Hi {{ nickname }}')
  expect(email.unknownVariables).toEqual(['nickname'])
  expect(email.missingVariables.sort()).toEqual(['booking_link', 'cycle_name'])
  expect(email.html).toContain('{{nickname}}')
  expect(email.html).toContain('{{ cycle_name }}')
  expect(email.html).not.toMatch(/<a [^>]*>book<\/a>/)
  expect(email.text).toBe('Hi {{nickname}} Alex [book]({{booking_link}}) {{ cycle_name }}')
})

test('template cannot forge the internal placeholder tokens', () => {
  const email = renderEmail({ subject: 'x', body_md: 'tbcvar1x0x tbcvarabcx0x {{first_name}}' }, vars)
  expect(body(email.html)).toContain('tbcvar1x0x tbcvarabcx0x Alex')
})

test('findMissingVariables checks the required variables per template', () => {
  const invite = { subject: 'Interview', body_md: 'Book here: {{ booking_link }}' }
  expect(findMissingVariables(invite, vars, 'interview_invite')).toEqual([])
  expect(findMissingVariables(invite, { ...vars, booking_link: '' }, 'interview_invite')).toEqual(['booking_link'])
  expect(findMissingVariables(invite, { ...vars, booking_link: 'javascript:alert(1)' }, 'interview_invite')).toEqual(['booking_link'])
  expect(findMissingVariables({ subject: 'x', body_md: 'no link' }, vars, 'interview_invite_follow_up')).toEqual(['booking_link'])
  expect(findMissingVariables({ subject: 'x', body_md: 'no link' }, vars, 'application_received')).toEqual(['withdraw_link'])
  expect(findMissingVariables({ subject: 'x', body_md: 'no link' }, vars, 'rejection')).toEqual([])
})

test('every template key renders the seeded default style without leftovers', () => {
  for (const key of RECRUITING_TEMPLATE_KEYS) {
    const email = renderEmail({ subject: `Subject ${key}`, body_md: 'Hi {{first_name}},\n\nBook: {{booking_link}}\n[withdraw]({{withdraw_link}})' }, vars)
    expect(email.html).not.toContain('tbcvar')
    expect(email.html).not.toContain('{{')
  }
})

test('safeHttpUrl', () => {
  expect(safeHttpUrl(' https://cal.example.invalid/x ')).toBe('https://cal.example.invalid/x')
  expect(safeHttpUrl('http://a.example')).toBe('http://a.example/')
  expect(safeHttpUrl('mailto:a@b.example')).toBeNull()
  expect(safeHttpUrl('https://a.example/x y')).toBeNull()
  expect(safeHttpUrl('')).toBeNull()
  expect(safeHttpUrl(null)).toBeNull()
})
