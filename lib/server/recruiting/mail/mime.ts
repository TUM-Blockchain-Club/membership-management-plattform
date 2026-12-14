import 'server-only'

// RFC 5322 / 2045 / 2047 message builder for Gmail: multipart/alternative
// with a UTF-8 text and HTML part (base64), encoded-word headers for non-ASCII, CRLF line ends.
// Header values are stripped of CR/LF so no value can inject headers.
import { randomBytes } from 'node:crypto'
import { isPlainEmail } from './config'

export type MimeAddress = { email: string; name?: string | null }

export type MimeMessageInput = {
  from: MimeAddress
  to: MimeAddress
  replyTo?: string | null
  bcc?: string
  subject: string
  /** Our own RFC Message-ID (with angle brackets): known before sending, so retries can be checked. */
  messageId?: string | null
  text: string
  html: string
  /** RFC Message-ID (with angle brackets) of the message this one answers. */
  inReplyTo?: string | null
  /** Message-IDs of the thread, oldest first. */
  references?: string[]
  /** Extra `X-` headers (ASCII values). */
  extraHeaders?: Record<string, string>
  date?: Date
  boundary?: string
}

const CRLF = '\r\n'
const stripControls = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
const isPrintableAscii = (value: string) => /^[\u0020-\u007e]*$/.test(value)

/** RFC 2047 B-encoded words, split on character boundaries so each word is ≤ 75 chars. */
export function encodeWords(value: string): string {
  const words: string[] = []
  let chunk = ''
  for (const char of value) {
    const next = chunk + char
    // "=?UTF-8?B?" + base64 + "?=" ≤ 75  →  base64 ≤ 63  →  ≤ 45 bytes.
    if (Buffer.byteLength(next, 'utf8') > 45) {
      words.push(chunk)
      chunk = char
    } else {
      chunk = next
    }
  }
  if (chunk) words.push(chunk)
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`).join(`${CRLF} `)
}

/** Unstructured header text (Subject): plain if printable ASCII and short, else encoded words. */
export function encodeHeaderText(value: string): string {
  const clean = stripControls(value)
  if (isPrintableAscii(clean) && clean.length <= 900 && !/=\?/.test(clean)) return clean
  return encodeWords(clean)
}

export function formatAddress(address: MimeAddress): string {
  const email = stripControls(address.email)
  if (!isPlainEmail(email) || !isPrintableAscii(email)) throw new Error('invalid email address')
  const name = stripControls(address.name ?? '')
  if (!name) return email
  if (isPrintableAscii(name) && !/=\?/.test(name)) {
    return `"${name.replace(/(["\\])/g, '\\$1')}" <${email}>`
  }
  return `${encodeWords(name)} <${email}>`
}

const MESSAGE_ID = /^<[^<>\s]+@[^<>\s]+>$/
export const isMessageId = (value: string | null | undefined): value is string => !!value && MESSAGE_ID.test(value.trim())

function base64Lines(content: string): string {
  return (Buffer.from(content.replace(/\r?\n/g, CRLF), 'utf8').toString('base64').match(/.{1,76}/g) ?? []).join(CRLF)
}

/** The complete message as a string with CRLF line endings. */
export function buildMimeMessage(input: MimeMessageInput): string {
  const boundary = input.boundary ?? `tbc-${randomBytes(12).toString('hex')}`
  const headers: string[] = [
    `From: ${formatAddress(input.from)}`,
    `To: ${formatAddress(input.to)}`,
  ]
  if (input.bcc) headers.push('Bcc: ' + formatAddress({ email: input.bcc }))
  if (input.replyTo) headers.push(`Reply-To: ${formatAddress({ email: input.replyTo })}`)
  headers.push(`Subject: ${encodeHeaderText(input.subject)}`)
  headers.push(`Date: ${(input.date ?? new Date()).toUTCString().replace('GMT', '+0000')}`)
  if (isMessageId(input.messageId)) headers.push(`Message-ID: ${input.messageId.trim()}`)
  if (isMessageId(input.inReplyTo)) headers.push(`In-Reply-To: ${input.inReplyTo.trim()}`)
  const references = (input.references ?? []).map((id) => id.trim()).filter(isMessageId)
  if (references.length) headers.push(`References: ${references.slice(-20).join(`${CRLF} `)}`)
  for (const [name, value] of Object.entries(input.extraHeaders ?? {})) {
    if (/^X-[A-Za-z0-9-]+$/.test(name) && isPrintableAscii(value)) headers.push(`${name}: ${stripControls(value)}`)
  }
  headers.push('MIME-Version: 1.0')
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`)

  const part = (type: string, content: string) => [
    `--${boundary}`,
    `Content-Type: ${type}; charset="UTF-8"`,
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(content),
  ].join(CRLF)

  return [
    headers.join(CRLF),
    '',
    part('text/plain', input.text),
    part('text/html', input.html),
    `--${boundary}--`,
    '',
  ].join(CRLF)
}

/** "Name <a@b>" or "a@b" → lower-case address, or null. */
export function parseEmailAddress(header: string | null | undefined): string | null {
  if (!header) return null
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(header)
  const candidate = (angle ? angle[1] : header.split(',')[0]).trim().replace(/^"|"$/g, '').toLowerCase()
  return isPlainEmail(candidate) ? candidate : null
}

/** Every address in an address-list header ("A <a@x>, b@y"), lower-case, valid ones only. */
export function parseEmailAddresses(header: string | null | undefined): string[] {
  if (!header) return []
  const found = new Set<string>()
  for (const match of header.matchAll(/<([^<>\s]+@[^<>\s]+)>|([^\s<>,;"]+@[^\s<>,;"]+)/g)) {
    const candidate = (match[1] ?? match[2]).toLowerCase()
    if (isPlainEmail(candidate)) found.add(candidate)
  }
  return [...found]
}

/** Message-IDs in an In-Reply-To or References header, in order. */
export const parseMessageIds = (header: string | null | undefined): string[] =>
  (header ?? '').match(/<[^<>\s]+@[^<>\s]+>/g) ?? []

export const toGmailRaw = (message: string) => Buffer.from(message, 'utf8').toString('base64url')
