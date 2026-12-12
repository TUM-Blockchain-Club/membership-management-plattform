// STUB owned by E4, which replaces it with the Markdown renderer (`marked`, raw HTML disabled,
// branded layout). The signature is the contract; keep it when replacing.
//
// This naive version is safe: the whole body is HTML-escaped (Markdown is not interpreted), blank
// lines become paragraphs, and variables are substituted after escaping.

export type RenderedEmail = { subject: string; html: string; text: string }

const VARIABLE_PATTERN = /\{\{\s*([a-z_]+)\s*\}\}/g

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function fill(text: string, variables: Record<string, string>, transform: (value: string) => string): string {
  return text.replace(VARIABLE_PATTERN, (_match, name: string) => transform(variables[name] ?? ''))
}

export function renderEmail(
  template: { subject: string; body_md: string },
  variables: Record<string, string>,
): RenderedEmail {
  const subject = fill(template.subject, variables, (value) => value).replace(/[\r\n]+/g, ' ').trim()
  const text = fill(template.body_md, variables, (value) => value)
  const html = escapeHtml(template.body_md)
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${fill(paragraph, variables, escapeHtml).replace(/\n/g, '<br>')}</p>`)
    .join('\n')
  return { subject, html, text }
}
