'use client'

import { useId, useState, type KeyboardEvent } from 'react'
import { CheckIcon, PlusIcon, XIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

// The same limits the API applies.
const MAX_ITEMS = 100
const MAX_ITEM_LENGTH = 254

export type ListOption = { value: string; label?: string | null; description?: string | null }

/**
 * A list of groups, teams or collections. With `options` (read from the platform) entries are
 * picked from a searchable list; without, they are typed.
 */
export function TagListField({
  label,
  item,
  description,
  values,
  onChange,
  options,
  inherited = [],
}: {
  label: string
  item: string
  description?: string
  values: readonly string[]
  onChange: (values: string[]) => void
  options?: readonly ListOption[]
  /** Entries the row already inherits; shown, but not removable here. */
  inherited?: readonly string[]
}) {
  const inputId = useId()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const has = (value: string) => values.some((existing) => existing.toLowerCase() === value.toLowerCase())
  const isInherited = (value: string) => inherited.some((existing) => existing.toLowerCase() === value.toLowerCase())

  function add(raw: string) {
    const value = raw.trim()
    if (!value) return
    if (value.length > MAX_ITEM_LENGTH) return setError(`A ${item} can have at most ${MAX_ITEM_LENGTH} characters.`)
    if (has(value) || isInherited(value)) return setError(`This ${item} is already listed.`)
    if (values.length >= MAX_ITEMS) return setError(`A rule can list at most ${MAX_ITEMS} entries.`)
    onChange([...values, value])
    setDraft('')
    setError(null)
  }

  function toggle(value: string) {
    if (has(value)) onChange(values.filter((existing) => existing.toLowerCase() !== value.toLowerCase()))
    else add(value)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    add(draft)
  }

  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
      {description && <FieldDescription>{description}</FieldDescription>}
      {values.length > 0 || inherited.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={label}>
          {inherited.map((value) => (
            <li key={`inherited-${value}`}>
              <Badge variant="outline" className="h-auto max-w-full py-0.5 font-normal whitespace-normal text-muted-foreground">
                <span className="break-all">{value}</span>
                <span className="sr-only">, inherited</span>
              </Badge>
            </li>
          ))}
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
      {options ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button id={inputId} type="button" variant="outline" aria-label={`Add ${item} to ${label.toLowerCase()}`} className="w-full justify-start font-normal text-muted-foreground">
              <PlusIcon data-icon="inline-start" aria-hidden="true" />
              Add {item}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-(--radix-popover-trigger-width) p-0">
            <Command>
              <CommandInput placeholder={`Search ${label.toLowerCase()}`} />
              <CommandList>
                <CommandEmpty>No {item} found.</CommandEmpty>
                <CommandGroup>
                  {options.map((option) => {
                    const selected = has(option.value)
                    const fromAbove = isInherited(option.value)
                    return (
                      <CommandItem
                        key={option.value}
                        value={`${option.value} ${option.label ?? ''}`}
                        disabled={fromAbove}
                        onSelect={() => toggle(option.value)}
                      >
                        <CheckIcon aria-hidden="true" className={cn(!(selected || fromAbove) && 'invisible')} />
                        <div className="flex min-w-0 flex-col">
                          <span className="truncate">{option.value}</span>
                          {(option.label || option.description || fromAbove) && (
                            <span className="truncate text-xs text-muted-foreground">
                              {fromAbove ? 'Inherited' : [option.label, option.description].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </div>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      ) : (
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
          <Button type="button" variant="outline" onClick={() => add(draft)} disabled={!draft.trim()}>
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            Add {item}
          </Button>
        </div>
      )}
      {error && <FieldError>{error}</FieldError>}
    </Field>
  )
}
