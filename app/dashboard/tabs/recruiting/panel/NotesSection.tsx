'use client'

import { useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { RECRUITING_LIMITS } from '@/lib/recruiting/constants'
import type { RecruitingApplicationDetail } from '@/lib/recruiting/types'
import { MemberAvatar } from '../shell/badges'
import { formatDateTime } from '../table/cells'

export function NotesSection({ detail, onAdded }: { detail: RecruitingApplicationDetail; onAdded: () => Promise<unknown> | void }) {
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!body.trim()) return
    setSaving(true)
    try {
      const response = await fetch(`/api/recruiting/applications/${detail.id}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload?.ok) throw new Error(payload?.message ?? 'The note could not be saved.')
      setBody('')
      await onAdded()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The note could not be saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex flex-col gap-2">
        <Textarea
          aria-label="New note"
          placeholder="Add a note for the board (visible to everyone with recruiting access)…"
          value={body}
          maxLength={RECRUITING_LIMITS.noteMaxLength}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit(event) }}
          rows={3}
          data-testid="note-input"
        />
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>Ctrl/⌘ + Enter to add</span>
          <Button type="submit" size="sm" disabled={saving || !body.trim()}>{saving && <Spinner data-icon="inline-start" />}Add note</Button>
        </div>
      </form>
      {detail.notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No notes yet.</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="notes-list">
          {detail.notes.map((note) => {
            const author = note.author_member_id ? detail.members[note.author_member_id] : undefined
            return (
              <li key={note.id} className="flex gap-2.5">
                <MemberAvatar member={author} />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground">{author?.name ?? 'Unknown'}</span> · {formatDateTime(note.created_at)}</p>
                  <p className="text-sm whitespace-pre-wrap">{note.body}</p>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
