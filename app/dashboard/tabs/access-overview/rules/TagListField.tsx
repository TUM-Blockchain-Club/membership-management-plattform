'use client'

import { useId, useState, type KeyboardEvent } from 'react'
import { PlusIcon, XIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'

// The same limits the API applies.
const MAX_ITEMS = 100
const MAX_ITEM_LENGTH = 254

export function TagListField({
  label,
  item,
  description,
  values,
  onChange,
}: {
  label: string
  item: string
  description?: string
  values: readonly string[]
  onChange: (values: string[]) => void
}) {
  const inputId = useId()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  function add() {
    const value = draft.trim()
    if (!value) return
    if (value.length > MAX_ITEM_LENGTH) return setError(`A ${item} can have at most ${MAX_ITEM_LENGTH} characters.`)
    if (values.some((existing) => existing.toLowerCase() === value.toLowerCase())) return setError(`This ${item} is already listed.`)
    if (values.length >= MAX_ITEMS) return setError(`A rule can list at most ${MAX_ITEMS} entries.`)
    onChange([...values, value])
    setDraft('')
    setError(null)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    add()
  }

  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
      {description && <FieldDescription>{description}</FieldDescription>}
      {values.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={label}>
          {values.map((value) => (
            <li key={value}>
              <Badge variant="secondary" className="h-auto max-w-full gap-0.5 py-0.5 pr-0.5 whitespace-normal">
                <span className="break-all">{value}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-5"
                  onClick={() => onChange(values.filter((existing) => existing !== value))}
                >
                  <XIcon aria-hidden="true" />
                  <span className="sr-only">Remove {value}</span>
                </Button>
              </Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No {label.toLowerCase()}.</p>
      )}
      <div className="flex gap-2">
        <Input
          id={inputId}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            setError(null)
          }}
          onKeyDown={onKeyDown}
          aria-invalid={error ? true : undefined}
          autoComplete="off"
          spellCheck={false}
        />
        <Button type="button" variant="outline" onClick={add} disabled={!draft.trim()}>
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          Add {item}
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </Field>
  )
}
