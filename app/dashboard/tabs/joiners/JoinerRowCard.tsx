'use client'

import { useState } from 'react'
import { CheckCircle2Icon, KeyRoundIcon, PencilIcon, XCircleIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { SELF_SELECTABLE_DEPARTMENTS } from '@/lib/memberOptions'
import type {
  JoinerPreviewRow,
  JoinerProcessResult,
  JoinerRowOverride,
  JoinerRowState,
} from '@/lib/joiners/types'

const STATE_BADGE: Record<
  JoinerRowState,
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  ready: { label: 'Ready', variant: 'default' },
  unfinished: { label: 'Unfinished', variant: 'secondary' },
  done: { label: 'Done', variant: 'outline' },
  already_member: { label: 'Already a member', variant: 'outline' },
  needs_decision: { label: 'Needs a decision', variant: 'destructive' },
  cannot_be_used: { label: 'Cannot be used', variant: 'destructive' },
  replaced: { label: 'Replaced', variant: 'outline' },
}

interface JoinerRowCardProps {
  row: JoinerPreviewRow
  testId: string
  checked: boolean
  selectable: boolean
  override?: JoinerRowOverride
  running: boolean
  isActiveRow: boolean
  result?: JoinerProcessResult
  resending: boolean
  resendFeedback?: string | null
  onToggle: (checked: boolean) => void
  onApplyOverride: (submissionId: string, next: JoinerRowOverride) => void
  onResendPassword: (
    rowKeySubmissionId: string,
    logSubmissionId: string,
    privateEmail?: string,
  ) => void
}

function summarizePlannedAccess(row: JoinerPreviewRow): string {
  const auto: string[] = []
  if (row.plannedGoogleGroups.length > 0) {
    auto.push(`Google groups (${row.plannedGoogleGroups.length})`)
  }
  if (row.plannedTally) auto.push('Tally')

  const manualPlatforms = [
    ...new Set(row.plannedManualTasks.map((t) => t.platform)),
  ]
  const parts: string[] = []
  if (auto.length > 0) parts.push(auto.join(', '))
  if (manualPlatforms.length > 0) parts.push(`by hand: ${manualPlatforms.join(', ')}`)
  return parts.join(' · ')
}

export function JoinerRowCard({
  row,
  testId,
  checked,
  selectable,
  override,
  running,
  isActiveRow,
  result,
  resending,
  resendFeedback,
  onToggle,
  onApplyOverride,
  onResendPassword,
}: JoinerRowCardProps) {
  const [editing, setEditing] = useState(
    row.state === 'needs_decision' &&
      (row.decisionReason === 'address_taken' || row.decisionReason === 'address_required'),
  )
  const [draftClubEmail, setDraftClubEmail] = useState(
    override?.clubEmail ?? row.clubEmail ?? '',
  )
  const [draftPrivateEmail, setDraftPrivateEmail] = useState(
    override?.privateEmail ?? row.privateEmail ?? '',
  )
  const [draftDepartment, setDraftDepartment] = useState(
    override?.department ?? row.department,
  )

  const displayState = result?.state ?? row.state
  const badge = STATE_BADGE[displayState]
  const displayClubEmail = result?.clubEmail ?? row.clubEmail
  const steps = result?.steps ?? row.steps
  const canEditAny =
    !running &&
    row.state !== 'already_member' &&
    row.state !== 'replaced' &&
    row.state !== 'cannot_be_used' &&
    (row.canEditClubEmail || row.canEditPrivateEmail || row.canEditDepartment)
  const canResend = !running && (result?.canResendPassword ?? row.canResendPassword)

  const handleSaveEdits = () => {
    const next: JoinerRowOverride = { ...override }
    if (row.canEditClubEmail && draftClubEmail.trim()) {
      next.clubEmail = draftClubEmail.trim()
    }
    if (row.canEditPrivateEmail && draftPrivateEmail.trim()) {
      next.privateEmail = draftPrivateEmail.trim()
    }
    if (row.canEditDepartment && draftDepartment.trim()) {
      next.department = draftDepartment.trim()
    }
    onApplyOverride(row.submissionId, next)
    setEditing(false)
  }

  return (
    <div
      data-testid={testId}
      className="flex flex-col gap-2.5 rounded-xl border border-border bg-card/80 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <Checkbox
            aria-label={`Select ${row.fullName}`}
            checked={selectable && checked}
            disabled={!selectable || running}
            onCheckedChange={(val) => onToggle(val === true)}
            className="mt-0.5"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-foreground">{row.fullName}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {displayClubEmail || '—'}
              </span>
              <span className="text-xs text-muted-foreground">
                {row.department || '—'}
              </span>
            </div>
            {row.state !== 'already_member' &&
              row.state !== 'replaced' &&
              row.state !== 'cannot_be_used' && (
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {summarizePlannedAccess(row) || 'No automated access rules'}
                </p>
              )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isActiveRow && <Spinner className="size-4" />}
          <Badge variant={badge.variant}>{badge.label}</Badge>
          {canEditAny && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDraftClubEmail(override?.clubEmail ?? row.clubEmail ?? '')
                setDraftPrivateEmail(override?.privateEmail ?? row.privateEmail ?? '')
                setDraftDepartment(override?.department ?? row.department)
                setEditing((prev) => !prev)
              }}
            >
              <PencilIcon className="mr-1 size-3.5" />
              Edit
            </Button>
          )}
          {canResend && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={resending}
              onClick={() =>
                onResendPassword(
                  row.submissionId,
                  result?.logSubmissionId ?? row.logSubmissionId ?? row.submissionId,
                  override?.privateEmail ?? row.privateEmail,
                )
              }
            >
              <KeyRoundIcon className="mr-1 size-3.5" />
              {resending ? 'Sending…' : 'Send new password'}
            </Button>
          )}
        </div>
      </div>

      {(row.stateReason || result?.error || result?.message) && (
        <p className="pl-7 text-xs text-muted-foreground">
          {result?.error || result?.message || row.stateReason}
        </p>
      )}

      {resendFeedback && (
        <p className="pl-7 text-xs font-medium text-foreground">{resendFeedback}</p>
      )}

      {row.state === 'needs_decision' && row.decisionReason === 'name_collision' && !running && (
        <div className="flex flex-wrap items-center gap-2 pl-7">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() =>
              onApplyOverride(row.submissionId, {
                ...override,
                confirmDifferentPerson: true,
                ...(row.suggestedClubEmail && !override?.clubEmail
                  ? { clubEmail: row.suggestedClubEmail }
                  : {}),
              })
            }
          >
            Confirm different person
            {row.suggestedClubEmail ? ` & use ${row.suggestedClubEmail}` : ''}
          </Button>
        </div>
      )}

      {row.state === 'needs_decision' &&
        row.decisionReason === 'address_taken' &&
        row.suggestedClubEmail &&
        !running && (
          <div className="flex flex-wrap items-center gap-2 pl-7">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setDraftClubEmail(row.suggestedClubEmail!)
                setEditing(false)
                onApplyOverride(row.submissionId, {
                  ...override,
                  clubEmail: row.suggestedClubEmail!,
                })
              }}
            >
              Use {row.suggestedClubEmail}
            </Button>
          </div>
        )}

      {editing && !running && (
        <div className="mt-1 grid gap-3 rounded-lg border border-border bg-muted/30 p-3 pl-7 sm:grid-cols-3">
          {row.canEditClubEmail && (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-muted-foreground">
                Club address
              </label>
              <Input
                value={draftClubEmail}
                onChange={(e) => setDraftClubEmail(e.target.value)}
                placeholder="first.last@tum-blockchain.com"
              />
            </div>
          )}
          {row.canEditPrivateEmail && (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-muted-foreground">
                Private email
              </label>
              <Input
                type="email"
                value={draftPrivateEmail}
                onChange={(e) => setDraftPrivateEmail(e.target.value)}
              />
            </div>
          )}
          {row.canEditDepartment && (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-muted-foreground">
                Department
              </label>
              <Select value={draftDepartment} onValueChange={setDraftDepartment}>
                <SelectTrigger>
                  <SelectValue placeholder="Department" />
                </SelectTrigger>
                <SelectContent>
                  {SELF_SELECTABLE_DEPARTMENTS.map((dept) => (
                    <SelectItem key={dept} value={dept}>
                      {dept}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex items-center gap-2 sm:col-span-3">
            <Button type="button" size="sm" onClick={handleSaveEdits}>
              Apply changes
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setEditing(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {(result || row.state === 'unfinished' || row.state === 'done') && (
        <div className="flex flex-wrap items-center gap-3 pl-7 text-xs">
          <StepPill
            label="Account"
            ok={steps.googleAccount === 'done'}
            failed={steps.googleAccount === 'collision'}
          />
          <StepPill
            label="Email"
            ok={steps.email === 'sent'}
            failed={steps.email === 'failed'}
          />
          <StepPill
            label="Access"
            ok={steps.access === 'done'}
            failed={steps.access === 'partial'}
          />
        </div>
      )}
    </div>
  )
}

function StepPill({
  label,
  ok,
  failed,
}: {
  label: string
  ok: boolean
  failed: boolean
}) {
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground">
      {ok ? (
        <CheckCircle2Icon className="size-3.5 text-green-500" />
      ) : failed ? (
        <XCircleIcon className="size-3.5 text-destructive" />
      ) : (
        <span className="size-2 rounded-full bg-muted-foreground/40" />
      )}
      <span>
        {label}: {ok ? 'Done' : failed ? 'Needs retry' : 'Pending'}
      </span>
    </span>
  )
}
