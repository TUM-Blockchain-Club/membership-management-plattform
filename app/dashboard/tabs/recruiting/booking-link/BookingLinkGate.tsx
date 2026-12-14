'use client'

import { useState, type FormEvent, type ReactNode } from 'react'
import { CalendarClockIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { useSaveBookingLink } from './useSaveBookingLink'

// Browsing and testing can proceed without a link. Invite and accept still require one.
export function BookingLinkGate({ children }: { children: ReactNode }) {
  const { bookingUrl, save, saving, error, setError } = useSaveBookingLink()
  const [value, setValue] = useState('')
  const [deferred, setDeferred] = useState(false)
  const blocked = !bookingUrl && !deferred

  async function submit(event: FormEvent) {
    event.preventDefault()
    await save(value)
  }

  return (
    <>
      <div inert={blocked || undefined} aria-hidden={blocked || undefined} className="min-w-0">
        {children}
      </div>
      <Dialog open={blocked}>
        <DialogContent
          showCloseButton={false}
          className="max-w-md"
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          data-testid="booking-link-gate"
        >
          <form onSubmit={submit} className="grid gap-4" noValidate>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2"><CalendarClockIcon className="size-5 text-primary" />Add your interview booking link</DialogTitle>
              <DialogDescription>
                When you invite or accept an applicant, the email includes your booking link so they can pick an interview slot with you.
                Any scheduling tool works (Calendly, cal.com, Google Calendar booking pages, …). You can change it later on your profile.
              </DialogDescription>
            </DialogHeader>
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="booking-link-input">Booking link</FieldLabel>
              <Input
                id="booking-link-input"
                type="url"
                inputMode="url"
                autoComplete="url"
                placeholder="https://calendly.com/your-name/30min"
                value={value}
                onChange={(event) => { setValue(event.target.value); setError(null) }}
                aria-invalid={error ? true : undefined}
                autoFocus
              />
              {error ? <FieldError>{error}</FieldError> : <FieldDescription>Must start with https://</FieldDescription>}
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={() => setDeferred(true)}>Add later</Button>
              <Button type="submit" disabled={saving}>
                {saving && <Spinner data-icon="inline-start" />}
                Save and continue
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
