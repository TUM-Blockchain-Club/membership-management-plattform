'use client'

import type { RecruitingApplicationDetail, RecruitingEventRow } from '@/lib/recruiting/types'
import { RECRUITING_TEMPLATE_DEFINITIONS } from '@/lib/recruiting/templateDefinitions'
import { formatDateTime } from '../table/cells'

const EVENT_LABELS: Record<string, string> = {
  submitted: 'Applied on the website',
  added_manually: 'Added manually',
  imported: 'Imported',
  invited: 'Invited to interview',
  scheduled: 'Interview scheduled',
  rescheduled: 'Interview rescheduled',
  interviewed: 'Marked interviewed',
  accepted: 'Accepted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
  reopened: 'Reopened',
  review_submitted: 'Reviewed',
  review_skipped: 'Skipped review',
  potential_marked: 'Marked as potential',
  potential_unmarked: 'Removed potential mark',
  note_added: 'Added a note',
  message_sent: 'Email sent',
  message_failed: 'Email failed',
  reply_received: 'Applicant replied',
  follow_up_queued: 'Follow-up queued',
  marked_unresponsive: 'Marked unresponsive',
  cv_checked: 'CV checked',
}

function describe(event: RecruitingEventRow): string {
  const label = EVENT_LABELS[event.type] ?? event.type.replace(/_/g, ' ')
  const template = typeof event.payload?.template_key === 'string' ? event.payload.template_key : null
  if (template) {
    const name = (RECRUITING_TEMPLATE_DEFINITIONS as Record<string, { label?: string }>)[template]?.label ?? template.replace(/_/g, ' ')
    return `${label}: ${name}`
  }
  if (event.type === 'withdrawn' && event.payload?.by === 'applicant') return 'Withdrawn by the applicant'
  return label
}

function detailLines(event: RecruitingEventRow): string[] {
  const lines: string[] = []
  if (event.type === 'accepted') {
    const bypassed = Boolean(event.payload?.bypassed_screening)
    const reason = typeof event.payload?.override_reason === 'string' ? event.payload.override_reason.trim() : ''
    if (bypassed) lines.push('Direct offer (bypassed screening)')
    if (reason) lines.push(`Override reason: ${reason}`)
  }
  if (event.type === 'interviewed') {
    const interviewedAt = typeof event.payload?.interviewed_at === 'string' ? event.payload.interviewed_at : ''
    if (interviewedAt) lines.push(`Interviewed on ${formatDateTime(interviewedAt)}`)
  }
  return lines
}

export function ActivityTimeline({ detail }: { detail: RecruitingApplicationDetail }) {
  if (!detail.events.length) return <p className="text-sm text-muted-foreground">No activity yet.</p>
  return (
    <ol className="relative flex flex-col gap-3 border-l border-border pl-4" data-testid="activity-timeline">
      {detail.events.map((event) => {
        const actor = event.actor_member_id ? detail.members[event.actor_member_id]?.name ?? `Member #${event.actor_member_id}` : null
        const details = detailLines(event)
        return (
          <li key={event.id} className="relative">
            <span className="absolute top-1.5 -left-[1.3rem] size-2 rounded-full bg-muted-foreground/60 ring-4 ring-popover" aria-hidden />
            <p className="text-sm">{describe(event)}{actor && <span className="text-muted-foreground"> · {actor}</span>}</p>
            {details.map((line) => (
              <p key={line} className="text-xs text-foreground/80">{line}</p>
            ))}
            <p className="text-xs text-muted-foreground">{formatDateTime(event.created_at)}</p>
          </li>
        )
      })}
    </ol>
  )
}
