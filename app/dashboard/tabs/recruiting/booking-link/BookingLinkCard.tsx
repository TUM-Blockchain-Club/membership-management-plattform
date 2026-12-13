'use client'

import { useState, type FormEvent } from 'react'
import { CalendarClockIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useSaveBookingLink } from './useSaveBookingLink'

/** "Interview booking link" on /profile for members with recruiting access. Saved separately from the profile form. */
export function BookingLinkCard() {
  const { bookingUrl, save, saving, error, setError } = useSaveBookingLink()
  const [value, setValue] = useState(bookingUrl ?? '')
  const dirty = value.trim() !== (bookingUrl ?? '')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (await save(value, { allowEmpty: true })) toast.success(value.trim() ? 'Booking link saved.' : 'Booking link removed.')
  }

  return (
    <Card data-testid="profile-booking-link">
      <CardHeader className="flex flex-row items-center gap-2 pb-2">
        <CalendarClockIcon className="size-4 text-muted-foreground" aria-hidden="true" />
        <div className="flex flex-col gap-0.5">
          <CardTitle className="text-sm font-semibold">Interview booking link</CardTitle>
          <CardDescription>Goes into recruiting interview invites and acceptances you send.</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-start" noValidate>
          <Field data-invalid={error ? true : undefined} className="flex-1">
            <FieldLabel htmlFor="profile-booking-link" className="sr-only">Interview booking link</FieldLabel>
            <Input
              id="profile-booking-link"
              type="url"
              inputMode="url"
              placeholder="https://calendly.com/your-name/30min"
              value={value}
              onChange={(event) => { setValue(event.target.value); setError(null) }}
              aria-invalid={error ? true : undefined}
            />
            {error ? <FieldError>{error}</FieldError> : <FieldDescription>Any https:// scheduling link.</FieldDescription>}
          </Field>
          <Button type="submit" variant="outline" disabled={saving || !dirty}>
            {saving && <Spinner data-icon="inline-start" />}
            Save link
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
