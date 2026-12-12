// Email template renderer (plan 10.3, contracts §8). Pure and browser-safe: the Templates page
// preview (E5) and the sender (lib/server/recruiting/mail) use exactly this code.
//
// Safety model
// - Variables are never parsed as Markdown. Each `{{ name }}` is replaced by an opaque token before
//   Markdown runs and the token is swapped for the HTML-escaped value afterwards, so a value such
//   as `**x**`, `[x](javascript:...)` or `<script>` stays literal text.
// - Raw HTML in a template is escaped (shown as text), never passed through.
// - Links: only http(s) and mailto hrefs survive; anything else renders as plain text. The URL
//   variables (`booking_link`, `withdraw_link`) must be http(s) URLs; inside a Markdown link
//   (`[Book a slot]({{booking_link}})`) or on their own they become a link with the URL encoded
//   for the attribute. An invalid URL value renders as text without a link and is reported.
// - Unknown variables and variables without a value stay visible as `{{ name }}` and are reported,
//   so previews show what is wrong. Callers decide whether to send (see `findMissingVariables`).
import { Marked, type Tokens } from 'marked'
import type { RecruitingTemplateKey } from './constants'
import { RECRUITING_TEMPLATE_DEFINITIONS, RECRUITING_TEMPLATE_VARIABLES } from './templateDefinitions'

export type RenderedEmail = { subject: string; html: string; text: string }

export type RenderEmailResult = RenderedEmail & {
  /** Variables used in the template that are not recruiting template variables at all. */
  unknownVariables: string[]
  /** Known variables used in the template without a value in `variables`. */
  missingVariables: string[]
  /** URL variables whose value is not an http(s) URL (rendered as text, not as a link). */
  invalidUrlVariables: string[]
}

export type RenderEmailOptions = {
  /** Small grey line under the body, e.g. why the applicant gets this email. */
  footerNote?: string
}

export const RECRUITING_URL_VARIABLES = ['booking_link', 'withdraw_link'] as const

const KNOWN_VARIABLES = new Set<string>(RECRUITING_TEMPLATE_VARIABLES)
const URL_VARIABLES = new Set<string>(RECRUITING_URL_VARIABLES)
const VARIABLE_PATTERN = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** An absolute http(s) URL without whitespace or control characters, else null. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  // eslint-disable-next-line no-control-regex
  if (!trimmed || trimmed.length > 2000 || /[\s\u0000-\u001f\u007f<>"'`\\]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  if (!parsed.hostname || parsed.username || parsed.password) return null
  return parsed.href
}

function safeHref(href: string): string | null {
  const value = href.trim()
  if (/^mailto:[^\s<>"'`\\]+$/i.test(value)) return value
  return safeHttpUrl(value)
}

const hasValue = (variables: Record<string, string | null | undefined>, name: string) =>
  typeof variables[name] === 'string'

// ---------------------------------------------------------------------------------------------
// Inline styles (Gmail strips <style> in some clients; inline styles always work)
// ---------------------------------------------------------------------------------------------

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const TEXT_STYLE = `color: #1f2937; font-family: ${FONT}; font-size: 15px; line-height: 1.6;`
const LINK_STYLE = 'color: #2563eb; text-decoration: underline; word-break: break-word;'
const TAG_STYLES: Record<string, string> = {
  p: `margin: 0 0 16px 0; ${TEXT_STYLE}`,
  ul: `margin: 0 0 16px 0; padding-left: 24px; ${TEXT_STYLE}`,
  ol: `margin: 0 0 16px 0; padding-left: 24px; ${TEXT_STYLE}`,
  li: 'margin: 0 0 4px 0;',
  h1: `margin: 0 0 16px 0; font-size: 22px; line-height: 1.3; color: #0f172a; font-family: ${FONT};`,
  h2: `margin: 0 0 12px 0; font-size: 18px; line-height: 1.3; color: #0f172a; font-family: ${FONT};`,
  h3: `margin: 0 0 12px 0; font-size: 16px; line-height: 1.3; color: #0f172a; font-family: ${FONT};`,
  h4: `margin: 0 0 8px 0; font-size: 15px; color: #0f172a; font-family: ${FONT};`,
  h5: `margin: 0 0 8px 0; font-size: 15px; color: #0f172a; font-family: ${FONT};`,
  h6: `margin: 0 0 8px 0; font-size: 15px; color: #0f172a; font-family: ${FONT};`,
  blockquote: 'margin: 0 0 16px 0; padding: 0 0 0 12px; border-left: 3px solid #cbd5e1; color: #475569;',
  code: 'font-family: Menlo, Consolas, monospace; font-size: 13px; background: #f1f5f9; padding: 1px 4px; border-radius: 3px;',
  pre: 'margin: 0 0 16px 0; padding: 12px; background: #f1f5f9; border-radius: 6px; white-space: pre-wrap; word-break: break-word;',
  hr: 'border: none; border-top: 1px solid #e2e8f0; margin: 24px 0;',
  table: `border-collapse: collapse; margin: 0 0 16px 0; ${TEXT_STYLE}`,
  th: 'border: 1px solid #e2e8f0; padding: 6px 10px; text-align: left;',
  td: 'border: 1px solid #e2e8f0; padding: 6px 10px;',
}

// Only Marked's own tags can appear (raw HTML is escaped), so a tag-name match is exact.
function inlineStyles(html: string): string {
  return html.replace(/<(p|ul|ol|li|h[1-6]|blockquote|code|pre|hr|table|th|td)(\s[^>]*)?>/g, (match, tag: string, attrs = '') => {
    const style = TAG_STYLES[tag]
    if (!style || /\sstyle=/.test(attrs)) return match
    return `<${tag}${attrs} style="${style}">`
  })
}

const link = (href: string, inner: string) =>
  `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" style="${LINK_STYLE}">${inner}</a>`

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

type Slot = { name: string; raw: string }

function collectVariables(text: string, into: Set<string>) {
  for (const match of text.matchAll(VARIABLE_PATTERN)) into.add(match[1])
}

function report(names: Set<string>, variables: Record<string, string | null | undefined>) {
  const unknownVariables: string[] = []
  const missingVariables: string[] = []
  const invalidUrlVariables: string[] = []
  for (const name of names) {
    if (!KNOWN_VARIABLES.has(name)) unknownVariables.push(name)
    else if (!hasValue(variables, name)) missingVariables.push(name)
    else if (URL_VARIABLES.has(name) && variables[name] !== '' && !safeHttpUrl(variables[name])) invalidUrlVariables.push(name)
  }
  return { unknownVariables, missingVariables, invalidUrlVariables }
}

/** Plain substitution for the subject and the text part. Unknown/missing stay visible. */
function fillPlain(text: string, variables: Record<string, string | null | undefined>): string {
  return text.replace(VARIABLE_PATTERN, (raw, name: string) =>
    KNOWN_VARIABLES.has(name) && hasValue(variables, name) ? (variables[name] as string) : raw)
}

function renderBodyHtml(bodyMd: string, variables: Record<string, string | null | undefined>): string {
  // Opaque, Markdown-neutral tokens (letters and digits only) with a per-render nonce so template
  // text cannot forge one. Values are inserted after Markdown, in a single pass.
  const nonce = Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, '') || 'n'
  const slots: Slot[] = []
  const tokenFor = (index: number) => `tbcvar${nonce}x${index}x`
  const tokenPattern = new RegExp(`tbcvar${nonce}x(\\d+)x`, 'g')
  const exactToken = new RegExp(`^tbcvar${nonce}x(\\d+)x$`)
  const source = bodyMd.replace(/\r\n?/g, '\n').replace(VARIABLE_PATTERN, (raw, name: string) => {
    slots.push({ name, raw })
    return tokenFor(slots.length - 1)
  })

  const valueOf = (slot: Slot): string | null =>
    KNOWN_VARIABLES.has(slot.name) && hasValue(variables, slot.name) ? (variables[slot.name] as string) : null

  // Text position: escaped value; a valid URL variable becomes a link.
  const renderSlotText = (slot: Slot): string => {
    const value = valueOf(slot)
    if (value === null) return escapeHtml(slot.raw)
    if (URL_VARIABLES.has(slot.name)) {
      const url = safeHttpUrl(value)
      if (url) return link(url, escapeHtml(value.trim()))
    }
    return escapeHtml(value)
  }

  const marked = new Marked({ gfm: true, breaks: true, async: false })
  marked.use({
    renderer: {
      // Raw HTML in the template is shown as text, never interpreted.
      html({ text }: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(text)
      },
      link({ href, tokens }: Tokens.Link) {
        const inner = this.parser.parseInline(tokens)
        const slotMatch = exactToken.exec(href.trim())
        if (slotMatch) {
          const slot = slots[Number(slotMatch[1])]
          const value = slot ? valueOf(slot) : null
          const url = slot && URL_VARIABLES.has(slot.name) ? safeHttpUrl(value) : null
          return url ? link(url, inner) : inner
        }
        if (tokenPattern.test(href)) {
          tokenPattern.lastIndex = 0
          return inner
        }
        const url = safeHref(href)
        return url ? link(url, inner) : inner
      },
      image({ text }: Tokens.Image) {
        // No remote images in applicant emails (tracking, broken layouts): keep the alt text.
        return escapeHtml(text)
      },
    },
  })

  const html = marked.parse(source, { async: false }) as string
  return inlineStyles(html).replace(tokenPattern, (match, index: string) => {
    const slot = slots[Number(index)]
    return slot ? renderSlotText(slot) : ''
  })
}

/** Wraps rendered body HTML in the branded, table-based email layout (inline styles only). */
export function wrapEmailLayout(bodyHtml: string, subject: string, options: RenderEmailOptions = {}): string {
  const footer = options.footerNote
    ? `<p style="margin: 0 0 8px 0; color: #64748b; font-family: ${FONT}; font-size: 12px; line-height: 1.5;">${escapeHtml(options.footerNote)}</p>`
    : ''
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f4f5f7; -webkit-text-size-adjust: 100%;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #f4f5f7;">
<tr>
<td align="center" style="padding: 24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px; width: 100%;">
<tr>
<td style="padding: 0 4px 12px 4px; font-family: ${FONT}; font-size: 14px; font-weight: 700; letter-spacing: 0.02em; color: #0f172a;">TUM Blockchain Club</td>
</tr>
<tr>
<td style="background-color: #ffffff; border: 1px solid #e5e7eb; border-top: 4px solid #1d4ed8; border-radius: 8px; padding: 28px 24px 12px 24px; ${TEXT_STYLE}">
${bodyHtml}
</td>
</tr>
<tr>
<td style="padding: 16px 4px 0 4px;">
${footer}<p style="margin: 0; color: #64748b; font-family: ${FONT}; font-size: 12px; line-height: 1.5;">TUM Blockchain Club e.V. &middot; Munich, Germany &middot; Reply to this email to reach the recruiting team.</p>
</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>`
}

/**
 * Renders a template with variables. `subject` is single-line plain text, `html` the full email
 * document, `text` the Markdown with variables filled in. Also reports unknown/missing variables.
 */
export function renderEmail(
  template: { subject: string; body_md: string },
  variables: Record<string, string | null | undefined>,
  options: RenderEmailOptions = {},
): RenderEmailResult {
  const names = new Set<string>()
  collectVariables(template.subject, names)
  collectVariables(template.body_md, names)
  // eslint-disable-next-line no-control-regex
  const subject = fillPlain(template.subject, variables).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  const text = fillPlain(template.body_md.replace(/\r\n?/g, '\n'), variables)
  const html = wrapEmailLayout(renderBodyHtml(template.body_md, variables), subject, options)
  return { subject, html, text, ...report(names, variables) }
}

/**
 * Required variables (templateDefinitions.ts) that the template does not use or that have no
 * usable value: empty, or not an http(s) URL for the URL variables. Sending is refused when this
 * is non-empty.
 */
export function findMissingVariables(
  template: { subject: string; body_md: string },
  variables: Record<string, string | null | undefined>,
  key: RecruitingTemplateKey,
): string[] {
  const used = new Set<string>()
  collectVariables(template.subject, used)
  collectVariables(template.body_md, used)
  return RECRUITING_TEMPLATE_DEFINITIONS[key].requiredVariables.filter((name) => {
    if (!used.has(name)) return true
    const value = variables[name]
    if (typeof value !== 'string' || !value.trim()) return true
    return URL_VARIABLES.has(name) && !safeHttpUrl(value)
  })
}
