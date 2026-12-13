'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { RECRUITING_LIMITS } from '@/lib/recruiting/constants'

export function SaveViewDialog({
  open,
  onOpenChange,
  title,
  initialName = '',
  initialShared = false,
  submitLabel,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  initialName?: string
  initialShared?: boolean
  submitLabel: string
  onSubmit: (name: string, shared: boolean) => Promise<void>
}) {
  const [name, setName] = useState(initialName)
  const [shared, setShared] = useState(initialShared)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return setError('Give the view a name.')
    setSaving(true)
    setError(null)
    try {
      await onSubmit(name.trim(), shared)
      onOpenChange(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The view could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>Saves the columns, filters, sorting, grouping and layout you see now.</DialogDescription>
          </DialogHeader>
          <Field data-invalid={error ? true : undefined}>
            <FieldLabel htmlFor="view-name">Name</FieldLabel>
            <Input id="view-name" value={name} maxLength={RECRUITING_LIMITS.savedViewNameMaxLength} onChange={(event) => setName(event.target.value)} autoFocus />
            {error && <FieldError>{error}</FieldError>}
          </Field>
          <Field orientation="horizontal">
            <Switch id="view-shared" checked={shared} onCheckedChange={setShared} />
            <div className="flex flex-col">
              <FieldLabel htmlFor="view-shared">Share with everyone in recruiting</FieldLabel>
              <FieldDescription>Others see it as a tab; only you can change it.</FieldDescription>
            </div>
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving && <Spinner data-icon="inline-start" />}{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
