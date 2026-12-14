import type { RecruitingFormDefinition, RecruitingFormField } from '@/lib/recruiting/formDefinition'

export const FIELD_TYPE_LABELS: Record<RecruitingFormField['type'], string> = {
  short_text: 'Short text',
  long_text: 'Long text',
  email: 'Email',
  url: 'Link',
  select: 'Single choice',
  yes_no: 'Yes / No',
  checkbox: 'Checkbox',
  number: 'Number',
  rating_group: 'Rating per option',
  file: 'File upload',
  consent: 'Consent',
}

function formatValue(field: RecruitingFormField | undefined, value: string | number | boolean): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  const option = field?.options?.find((item) => item.value === String(value))
  return `“${option?.label ?? String(value)}”`
}

/** "Shown only when "Are you in Munich…" is No." */
export function describeCondition(definition: RecruitingFormDefinition, field: RecruitingFormField): string | null {
  if (!field.showIf) return null
  const source = definition.fields.find((item) => item.key === field.showIf!.field)
  return `Shown only when “${source?.label ?? field.showIf.field}” is ${formatValue(source, field.showIf.equals)}.`
}

/** Limits and ranges in plain words. */
export function describeConstraints(field: RecruitingFormField): string[] {
  const parts: string[] = []
  if (field.type === 'number' || field.type === 'rating_group') {
    if (field.min !== undefined && field.max !== undefined) parts.push(`${field.type === 'rating_group' ? 'Each rating' : 'Value'} from ${field.min} to ${field.max}`)
  }
  if (field.maxLength) parts.push(`Up to ${field.maxLength.toLocaleString('en')} characters`)
  if (field.type === 'file') {
    parts.push('PDF or DOCX')
    if (field.maxBytes) parts.push(`max ${Math.round(field.maxBytes / 1024 / 1024)} MB`)
  }
  if (field.suggestions?.length) parts.push(`Suggestions: ${field.suggestions.join(', ')}`)
  if (field.checkboxLabel) parts.push(`Checkbox text: “${field.checkboxLabel}”`)
  return parts
}

// Historical definitions keep their original upload hint. Show the current format policy
// alongside any additional instructions the board has supplied.
export function questionHelp(field: RecruitingFormField) {
  if (field.type !== 'file') return field.help
  const custom = field.help === 'PDF, at most 5 MB.' ? '' : field.help
  return [custom, 'PDF or DOCX, up to 5 MB. We convert DOCX files to PDF after submission.'].filter(Boolean).join(' ')
}
