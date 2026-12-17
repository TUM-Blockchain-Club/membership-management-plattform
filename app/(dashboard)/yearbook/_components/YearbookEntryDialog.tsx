'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { InfoIcon, Trash2Icon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import { YEARBOOK_MAX_ENTRY_LENGTH, type YearbookMemberSummary, type YearbookWrittenEntry } from '@/lib/yearbook'
import { YearbookMemberPhoto } from './YearbookMemberPhoto'
import { EMPTY_PHOTO_VALUE, YearbookPhotoField, type YearbookPhotoValue } from './YearbookPhotoField'
import { yearbookRequest } from './yearbookApi'

export function YearbookEntryDialog({
  member,
  entry,
  writable,
  onClose,
  onSaved,
}: {
  member: YearbookMemberSummary
  entry: YearbookWrittenEntry | null
  writable: boolean
  onClose: () => void
  /** Called with the saved message, or null after deleting it. */
  onSaved: (entry: YearbookWrittenEntry | null) => void
}) {
  const [body, setBody] = useState(entry?.body ?? '')
  const [photo, setPhoto] = useState<YearbookPhotoValue>(EMPTY_PHOTO_VALUE)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const busy = saving || deleting
  const firstName = member.name.split(' ')[0]
  const trimmedLength = body.trim().length
  const dirty = body !== (entry?.body ?? '') || photo.file !== null || photo.removed

  async function save() {
    setSaving(true)
    try {
      const form = new FormData()
      form.set('subjectId', String(member.id))
      form.set('body', body)
      if (photo.file) form.set('photo', photo.file)
      if (photo.removed) form.set('removePhoto', 'true')
      const { id } = await yearbookRequest<{ id: string }>('/api/yearbook/entries', { method: 'POST', body: form })
      toast.success(entry ? `Updated your message for ${firstName}.` : `Saved your message for ${firstName}.`)
      const keptPhoto = !photo.file && !photo.removed
      onSaved({
        id,
        subjectId: member.id,
        body: body.trim(),
        photoUrl: keptPhoto ? (entry?.photoUrl ?? null) : null,
        hasPhoto: photo.file ? true : keptPhoto && Boolean(entry?.hasPhoto),
        updatedAt: new Date().toISOString(),
      })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save your message.')
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (!entry) return
    setDeleting(true)
    try {
      await yearbookRequest(`/api/yearbook/entries/${entry.id}`, { method: 'DELETE' })
      toast.success(`Deleted your message for ${firstName}.`)
      onSaved(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete your message.')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="flex max-h-[90dvh] max-w-xl flex-col gap-0 overflow-hidden p-0" showCloseButton={!busy}>
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <div className="flex items-center gap-3">
            <YearbookMemberPhoto name={member.name} src={member.pictureUrl} className="size-10 text-sm" />
            <div className="min-w-0 flex-1 text-left">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle className="truncate">
                  {entry ? 'Your message for' : 'Write for'} {member.name}
                </DialogTitle>
                <Badge
                  variant="outline"
                  className={
                    member.isParticipant
                      ? 'border-emerald-500/25 bg-emerald-500/10 text-[11px] text-emerald-400'
                      : 'text-[11px] text-muted-foreground'
                  }
                >
                  {member.isParticipant ? 'Joined' : 'Not joined'}
                </Badge>
              </div>
              <DialogDescription className="truncate">
                {[member.department || 'TBC member', !member.isActive && member.status ? member.status : null]
                  .filter(Boolean)
                  .join(' · ')}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!member.isParticipant && (
            <Alert className="border-border bg-muted/30 px-3 py-2">
              <InfoIcon className="size-4 text-muted-foreground" />
              <AlertDescription className="text-xs leading-relaxed">
                {firstName} hasn&apos;t joined the yearbook yet. Your message is saved and will only be printed if they
                join.
              </AlertDescription>
            </Alert>
          )}

          <Field className="gap-2">
            <div className="flex items-center justify-between gap-2">
              <FieldLabel htmlFor="yearbook-entry-body">Message</FieldLabel>
              <span className="text-xs tabular-nums text-muted-foreground">
                {body.length}/{YEARBOOK_MAX_ENTRY_LENGTH}
              </span>
            </div>
            <Textarea
              id="yearbook-entry-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              maxLength={YEARBOOK_MAX_ENTRY_LENGTH}
              rows={4}
              className="min-h-26 resize-y"
              disabled={!writable || busy}
              placeholder={`A memory, an inside joke or what you'll miss about ${firstName}…`}
            />
            <FieldDescription className="text-xs">
              {member.isParticipant
                ? `${firstName} can read it on their yearbook page before it goes to print.`
                : 'Keep it kind: it ends up in print.'}
            </FieldDescription>
          </Field>

          <YearbookPhotoField
            label="Photo (optional)"
            description="A picture of the two of you or a shared memory. Location data is removed on upload."
            currentUrl={entry?.photoUrl ?? null}
            value={photo}
            onChange={setPhoto}
            onError={(message) => toast.error(message)}
            disabled={!writable || busy}
            previewMaxHeightClass="max-h-48"
          />
        </div>

        <DialogFooter className="mx-0 mb-0 shrink-0 border-border bg-muted/30 px-5 py-3.5 sm:justify-between">
          {entry && writable ? (
            <Button variant="outline" className="text-destructive" onClick={remove} disabled={busy}>
              <Trash2Icon data-icon="inline-start" />
              {deleting ? 'Deleting…' : 'Delete message'}
            </Button>
          ) : (
            <span />
          )}
          {writable ? (
            <Button onClick={save} disabled={busy || trimmedLength === 0 || !dirty}>
              {saving ? 'Saving…' : entry ? 'Save changes' : 'Save message'}
            </Button>
          ) : (
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
