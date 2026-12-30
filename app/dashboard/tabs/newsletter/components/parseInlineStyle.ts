/**
 * Parses an inline `style` attribute and keeps every declaration as written.
 *
 * Since 0.23, GrapesJS reads inline styles through the browser's CSSOM. That
 * turns `text-decoration:none` into `text-decoration-line:none;…`, splits
 * `padding` and `border`, and drops email-only properties such as `mso-*`,
 * which many email clients need in their original form.
 *
 * A property given more than once (a fallback) becomes an array, which GrapesJS
 * writes out again as separate declarations.
 */
export function parseInlineStyle(input: string): Record<string, string | string[]> {
  const style: Record<string, string | string[]> = {}
  const withoutComments = input.replace(/\/\*[\s\S]*?\*\//g, '')
  // Semicolons inside quotes or parentheses, as in data: URLs, belong to the value.
  const declarations = withoutComments.match(/(?:"[^"]*"|'[^']*'|\([^)]*\)|[^;])+/g) ?? []

  for (const declaration of declarations) {
    const separator = declaration.indexOf(':')
    if (separator < 0) continue

    const property = declaration.slice(0, separator).trim()
    const value = declaration.slice(separator + 1).trim()
    if (!property || !value) continue

    const current = style[property]
    style[property] = current === undefined ? value : [current, value].flat()
  }

  return style
}
