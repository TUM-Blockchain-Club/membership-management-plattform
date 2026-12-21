'use client'

// Approval pop-up for acceptance and rejection (plan 8.4): shows the exact email (recipient,
// subject, rendered body) that confirming sends, rendered on the server with the template and the
// same variables the transition snapshots. Accept adds the final department; reject an optional
// internal reason. With several applications (bulk reject) it lists every recipient and shows the
// first email as an example.
import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangleIcon, CircleAlertIcon, InfoIcon, MailIcon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
  normalizeDepartmentRatings,
  RECRUITING_DEPARTMENTS,
  RECRUITING_REQUIRED_REVIEWS,
  topDepartments,
  type RecruitingDepartment,
} from '@/lib/recruiting/constants'
import { getRecruitingWarnings } from '@/lib/recruiting/knockouts'
import type { RecruitingApplicationListItem, RecruitingMailDeliveryStatus } from '@/lib/recruiting/types'
import { RECRUITING_REJECTION_REASON_MAX_LENGTH, type RecruitingActionPayload } from './actionModel'
import type { RecruitingActionPreviewResponse } from './actionTypes'
import { fetchActionPreview } from './useRecruitingAction'

export type ApprovalAction = 'invite' | 'accept' | 'reject'

export type ApprovalApplication = Pick<RecruitingApplicationListItem, 'id' | 'full_name' | 'email' | 'department_ratings'> &
  Partial<
    Pick<
      RecruitingApplicationListItem,
      'stage' | 'review_count' | 'in_munich' | 'degree' | 'semester' | 'hours_per_week' | 'onboarding_available' | 'duplicate_name'
    >
  >

export type ApprovalDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  action: ApprovalAction
  /** One application, or several for a bulk rejection. */
  applications: ApprovalApplication[]
  /** Runs the action; the dialog stays open (busy) until it resolves. Resolve `false` to keep it open. */
  onConfirm: (payload: RecruitingActionPayload) => Promise<boolean | void>
}

type PreviewWithDelivery = RecruitingActionPreviewResponse & {
  mail_delivery?: RecruitingMailDeliveryStatus
}

const NO_DEPARTMENT = '__none__'

/** Wraps the server-rendered email for a sandboxed iframe (no scripts; links open a new tab). */
function toDocument(html: string): string {
  return html.replace(/<head(\s[^>]*)?>/i, (match) => `${match}<base target="_blank">`)
}

function EmailFrame({ html }: { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(320)
  const srcDoc = useMemo(() => toDocument(html), [html])
  const measure = () => {
    const doc = frame.current?.contentDocument
    if (doc?.documentElement) setHeight(Math.max(200, Math.min(doc.documentElement.scrollHeight + 2, 1600)))
  }
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-white">
      <iframe
        ref={frame}
        title="Email preview"
        // allow-same-origin only lets us size the frame; scripts stay disabled.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={srcDoc}
        onLoad={measure}
        className="block w-full"
        style={{ height }}
      />
    </div>
  )
}

export function ApprovalDialog({ open, onOpenChange, action, applications, onConfirm }: ApprovalDialogProps) {
  const first = applications[0]
  const bulk = applications.length > 1
  const [preview, setPreview] = useState<PreviewWithDelivery | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  // Mount per use (`{open && <ApprovalDialog … />}`): preselect only a single unambiguous top department (R16).
  const normalizedRatings = useMemo(() => normalizeDepartmentRatings(first?.department_ratings), [first?.department_ratings])
  const topDepts = useMemo(() => topDepartments(first?.department_ratings), [first?.department_ratings])
  const topSet = useMemo(() => new Set<string>(topDepts), [topDepts])
  const isDepartmentTied = topDepts.length > 1
  const [department, setDepartment] = useState<string>(() => (topDepts.length === 1 ? topDepts[0] : NO_DEPARTMENT))
  const [reason, setReason] = useState('')
  const [overrideReason, setOverrideReason] = useState('')
  const [busy, setBusy] = useState(false)
  const firstId = first?.id

  useEffect(() => {
    if (!open || !firstId) return
    let cancelled = false
    fetchActionPreview(firstId, action)
      .then((result) => { if (!cancelled) setPreview(result as PreviewWithDelivery) })
      .catch((error: unknown) => { if (!cancelled) setPreviewError(error instanceof Error ? error.message : 'Could not load the email preview.') })
    return () => { cancelled = true }
  }, [open, firstId, action])

  const invite = action === 'invite'
  const accept = action === 'accept'
  const reject = action === 'reject'
  const sendsEmail = Boolean(preview?.email)
  const automationOff = preview !== null && !preview.automation_enabled
  const mailDelivery = preview?.mail_delivery
  const nonLiveDelivery = mailDelivery !== undefined && mailDelivery.mode !== 'live'
  const reasonTooLong = reason.trim().length > RECRUITING_REJECTION_REASON_MAX_LENGTH
  const missing = preview?.email?.missing_variables ?? []

  // R12: Direct offer override when accepting without interview or < 2 reviews.
  const missingInterview = accept && first?.stage !== undefined && first.stage !== 'interviewed'
  const lowReviews = accept && first?.review_count !== undefined && first.review_count < RECRUITING_REQUIRED_REVIEWS
  const needsOverride = missingInterview || lowReviews
  const overrideMissing = needsOverride && overrideReason.trim().length === 0
  const knockoutWarnings = useMemo(() => {
    if (!accept || !first || first.in_munich === undefined) return []
    return getRecruitingWarnings({
      id: first.id,
      full_name: first.full_name,
      in_munich: first.in_munich ?? null,
      degree: first.degree ?? null,
      semester: first.semester ?? null,
      hours_per_week: first.hours_per_week ?? null,
      onboarding_available: first.onboarding_available ?? null,
    }).filter((warning) => warning.severity === 'knockout')
  }, [accept, first])

  const title = invite
    ? `Invite ${first?.full_name ?? 'applicant'} to interview`
    : accept
      ? `Accept ${first?.full_name ?? 'applicant'}`
      : bulk ? `Reject ${applications.length} applicants` : `Reject ${first?.full_name ?? 'applicant'}`

  const description = (() => {
    if (nonLiveDelivery) {
      if (invite) return 'Confirming queues the interview invitation with your booking link. You become the applicant’s owner.'
      if (accept) return 'Confirming queues this acceptance email. You become the applicant’s owner and coordinate the next steps.'
      return bulk
        ? 'Confirming queues this rejection email for each applicant.'
        : 'Confirming queues this rejection email.'
    }
    if (invite) return 'Confirming sends the interview invitation with your booking link. You become the applicant’s owner.'
    if (accept) return 'Confirming sends this email right away. You become the applicant’s owner and coordinate the next steps.'
    return bulk ? 'Confirming sends each applicant this email right away, one by one.' : 'Confirming sends this email right away.'
  })()

  const confirmLabel = (() => {
    if (busy) return invite ? 'Inviting…' : accept ? 'Accepting…' : 'Rejecting…'
    if (!preview || sendsEmail) {
      if (nonLiveDelivery) {
        if (invite) return 'Queue invitation'
        if (accept) return 'Queue acceptance'
        return bulk ? `Queue ${applications.length} rejections` : 'Queue rejection'
      }
      if (invite) return 'Send invitation'
      if (accept) return 'Send acceptance'
      return bulk ? `Send ${applications.length} rejections` : 'Send rejection'
    }
    if (invite) return 'Invite without email'
    if (accept) return 'Accept without email'
    return bulk ? `Reject ${applications.length} without email` : 'Reject without email'
  })()

  async function confirm() {
    if (reasonTooLong || overrideMissing) return
    setBusy(true)
    try {
      let payload: RecruitingActionPayload & { override_reason?: string | null } = {}
      if (accept) {
        payload = {
          final_department: department === NO_DEPARTMENT ? null : (department as RecruitingDepartment),
          ...(needsOverride ? { override_reason: overrideReason.trim() } : {}),
        }
      } else if (reject && reason.trim()) {
        payload = { reason: reason.trim() }
      }
      const done = await onConfirm(payload as RecruitingActionPayload)
      if (done !== false) onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent className="flex max-h-[90dvh] max-w-2xl flex-col gap-0 overflow-hidden p-0" showCloseButton={!busy} data-testid="approval-dialog">
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
          {accept && (
            <Field>
              <FieldLabel htmlFor="approval-department">Department</FieldLabel>
              <Select value={department} onValueChange={setDepartment} disabled={busy}>
                <SelectTrigger id="approval-department" className="w-full sm:w-80" data-testid="approval-department">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_DEPARTMENT}>Not decided yet</SelectItem>
                  {RECRUITING_DEPARTMENTS.map((name) => {
                    const score = normalizedRatings[name]
                    const isTop = topSet.has(name)
                    const suffix = isTop
                      ? isDepartmentTied
                        ? ` (${score}/5, top tied)`
                        : ` (${score}/5, top rated)`
                      : ''
                    return (
                      <SelectItem key={name} value={name}>
                        {name}{suffix}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
              <FieldDescription className="text-xs">
                {isDepartmentTied
                  ? `Multiple departments are tied at ${normalizedRatings[topDepts[0]]}/5. Choose the final department deliberately. Internal only; not part of the email.`
                  : 'Internal only; not part of the email.'}
              </FieldDescription>
            </Field>
          )}

          {needsOverride && (
            <div
              className="flex flex-col gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
              data-testid="approval-override-warning"
            >
              <div className="flex items-start gap-2 text-amber-800 dark:text-amber-200">
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <div className="flex flex-col gap-1">
                  <p className="font-medium">Direct offer — screening steps incomplete</p>
                  <ul className="list-disc pl-4 text-xs">
                    {lowReviews && (
                      <li>{first?.review_count ?? 0}/{RECRUITING_REQUIRED_REVIEWS} reviews submitted</li>
                    )}
                    {missingInterview && <li>No interview recorded</li>}
                    {knockoutWarnings.map((warning) => (
                      <li key={warning.key}>{warning.label}</li>
                    ))}
                  </ul>
                </div>
              </div>
              <Field data-invalid={overrideMissing || undefined}>
                <FieldLabel htmlFor="approval-override-reason">Override reason</FieldLabel>
                <Textarea
                  id="approval-override-reason"
                  data-testid="approval-override-reason"
                  value={overrideReason}
                  onChange={(event) => setOverrideReason(event.target.value)}
                  disabled={busy}
                  rows={2}
                  placeholder="Explain why screening or interview is bypassed (recorded in Activity)"
                  className="min-h-16 resize-y bg-background"
                />
                <FieldDescription className="text-xs">
                  Required to accept directly. Visible to board members in the activity timeline.
                </FieldDescription>
              </Field>
            </div>
          )}

          {reject && (
            <Field data-invalid={reasonTooLong || undefined}>
              <FieldLabel htmlFor="approval-reason">Reason <span className="font-normal text-muted-foreground">(optional)</span></FieldLabel>
              <Textarea
                id="approval-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                disabled={busy}
                rows={2}
                placeholder="e.g. Not based in Munich"
                aria-invalid={reasonTooLong || undefined}
                className="min-h-16 resize-y"
              />
              <FieldDescription className={reasonTooLong ? 'text-xs text-destructive' : 'text-xs'}>
                Internal only; the applicant never sees it. {reason.trim().length}/{RECRUITING_REJECTION_REASON_MAX_LENGTH}
              </FieldDescription>
            </Field>
          )}

          {bulk && (
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
              <p className="mb-1 text-xs text-muted-foreground">Recipients ({applications.length})</p>
              <ul className="max-h-32 overflow-y-auto text-sm" data-testid="approval-recipients">
                {applications.map((item) => (
                  <li key={item.id} className="flex min-w-0 gap-2 py-0.5">
                    <span className="truncate font-medium">{item.full_name}</span>
                    <span className="truncate text-muted-foreground">{item.email}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {previewError && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertDescription>{previewError}</AlertDescription>
            </Alert>
          )}

          {nonLiveDelivery && sendsEmail && (
            <Alert data-testid="approval-delivery-banner">
              <InfoIcon />
              <AlertDescription>
                {mailDelivery?.mode === 'preview'
                  ? `Preview mode is active: confirming queues this email for ${mailDelivery.preview_recipient ?? 'the designated test address'} instead of the applicant.`
                  : 'Email delivery is disabled in this environment: confirming queues this email without sending it.'}
              </AlertDescription>
            </Alert>
          )}

          {automationOff && (
            <Alert data-testid="approval-automation-off">
              <InfoIcon />
              <AlertDescription>Automatic emails are off for this semester: no email will be sent. Reach out to the applicant yourself.</AlertDescription>
            </Alert>
          )}

          {missing.length > 0 && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertDescription>
                Some values in this email are empty: {missing.map((name) => `{{${name}}}`).join(', ')}.{' '}
                {missing.includes('booking_link') ? 'Add your booking link first.' : 'Fix the template on the Templates page.'}
              </AlertDescription>
            </Alert>
          )}

          {!preview && !previewError && (
            <div className="flex flex-col gap-2" aria-label="Loading email preview">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-64 w-full" />
            </div>
          )}

          {preview?.email && (
            <section className="flex flex-col gap-2" aria-label="Email preview">
              <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
                <div className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2 gap-y-1">
                  <span className="text-muted-foreground">To</span>
                  <span className="truncate" data-testid="approval-to">
                    {bulk ? `${applications.length} applicants (each gets their own email)` : `${preview.email.to_name} <${preview.email.to}>`}
                  </span>
                  <span className="text-muted-foreground">Subject</span>
                  <span className="font-medium break-words" data-testid="approval-subject">{preview.email.subject}</span>
                </div>
              </div>
              <EmailFrame html={preview.email.html} />
              {bulk && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <MailIcon className="size-3.5" aria-hidden />
                  Example for {first?.full_name}. Names are personalised for each applicant.
                </p>
              )}
            </section>
          )}
        </div>

        <DialogFooter className="m-0 shrink-0 rounded-b-xl px-5 py-4">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button
            type="button"
            variant={reject ? 'destructive' : 'default'}
            onClick={() => void confirm()}
            disabled={busy || (!preview && !previewError) || reasonTooLong || overrideMissing}
            data-testid="approval-confirm"
          >
            {busy && <Spinner data-icon="inline-start" />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
