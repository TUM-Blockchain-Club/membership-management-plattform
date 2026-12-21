'use client'

// "Schedule interview" / "Reschedule": interview date and time in German time plus optional
// co-interviewers (members with recruiting access, at most 5).
import { useMemo, useState } from 'react'
import { AlertTriangleIcon, CheckIcon, ChevronsUpDownIcon, XIcon } from 'lucide-react'
import { DateTimePicker } from '@/components/date-picker'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import type { RecruitingApplicationListItem, RecruitingMemberSummary } from '@/lib/recruiting/types'
import { berlinLocalToIso, formatBerlin, isoToBerlinLocal } from '../cycles/cycleForm'
import { RECRUITING_MAX_CO_INTERVIEWERS, type RecruitingActionPayload } from './actionModel'
import { useActionContext } from './useRecruitingAction'
import { cn } from '@/lib/utils'

export type ScheduleDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  application: Pick<RecruitingApplicationListItem, 'id' | 'full_name' | 'interview_at' | 'co_interviewer_member_ids' | 'stage'> & {
    submitted_at?: string
  }
  onConfirm: (payload: RecruitingActionPayload) => Promise<boolean | void>
}

function CoInterviewerSelect({ value, onChange, members, ownId, disabled }: {
  value: number[]
  onChange: (ids: number[]) => void
  members: RecruitingMemberSummary[]
  ownId: number | null
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const byId = useMemo(() => new Map(members.map((member) => [member.id, member])), [members])
  const full = value.length >= RECRUITING_MAX_CO_INTERVIEWERS
  const toggle = (id: number) => onChange(value.includes(id) ? value.filter((item) => item !== id) : full ? value : [...value, id])
  return (
    <div className="flex flex-col gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button id="schedule-co" type="button" variant="outline" role="combobox" aria-expanded={open} disabled={disabled} className="w-full justify-between font-normal" data-testid="schedule-co-trigger">
            <span className={cn('truncate', !value.length && 'text-muted-foreground')}>
              {value.length ? `${value.length} selected` : 'Add co-interviewers'}
            </span>
            <ChevronsUpDownIcon data-icon="inline-end" className="opacity-60" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search members…" />
            <CommandList>
              <CommandEmpty>No member with recruiting access found.</CommandEmpty>
              <CommandGroup>
                {members.map((member) => {
                  const selected = value.includes(member.id)
                  return (
                    <CommandItem
                      key={member.id}
                      value={`${member.name} ${member.department ?? ''} ${member.id}`}
                      onSelect={() => toggle(member.id)}
                      disabled={!selected && full}
                    >
                      <CheckIcon className={cn('size-4', selected ? 'opacity-100' : 'opacity-0')} aria-hidden />
                      <span className="truncate">{member.name}{member.id === ownId ? ' (you)' : ''}</span>
                      {member.department && <span className="ml-auto truncate text-xs text-muted-foreground">{member.department}</span>}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Co-interviewers">
          {value.map((id) => (
            <li key={id}>
              <Badge variant="secondary" className="gap-1 pr-1">
                {byId.get(id)?.name ?? `Member ${id}`}
                <button
                  type="button"
                  className="rounded-sm p-0.5 text-muted-foreground transition-colors duration-100 hover:text-foreground"
                  onClick={() => onChange(value.filter((item) => item !== id))}
                  disabled={disabled}
                  aria-label={`Remove ${byId.get(id)?.name ?? 'member'}`}
                >
                  <XIcon className="size-3" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ScheduleDialog({ open, onOpenChange, application, onConfirm }: ScheduleDialogProps) {
  const { data: context } = useActionContext(open ? application.id : null)
  // Mount the dialog per use (`{open && <ScheduleDialog … />}`): state starts from the application.
  const [local, setLocal] = useState(() => isoToBerlinLocal(application.interview_at))
  const [coIds, setCoIds] = useState<number[]>(() => application.co_interviewer_member_ids ?? [])
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [pastConfirmed, setPastConfirmed] = useState(false)
  const [openedAt] = useState(() => Date.now())
  const reschedule = application.stage === 'scheduled'

  const iso = berlinLocalToIso(local)
  const inPast = iso !== null && Date.parse(iso) < openedAt
  const beforeSubmitted =
    iso !== null && Boolean(application.submitted_at) && Date.parse(iso) < Date.parse(application.submitted_at!)
  const needsPastConfirm = inPast || beforeSubmitted
  const error = attempted && !iso ? 'Pick the interview date and time.' : null

  async function submit() {
    setAttempted(true)
    if (!iso) return
    if (needsPastConfirm && !pastConfirmed) return
    setBusy(true)
    try {
      const done = await onConfirm({ interview_at: iso, co_interviewer_member_ids: coIds })
      if (done !== false) onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent className="flex max-h-[90dvh] max-w-md flex-col gap-0 overflow-hidden p-0" showCloseButton={!busy} data-testid="schedule-dialog">
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <DialogTitle>{reschedule ? 'Reschedule interview' : 'Schedule interview'}</DialogTitle>
          <DialogDescription>
            With {application.full_name}. German time (Europe/Berlin). No email is sent; this records the slot you agreed on.
          </DialogDescription>
        </DialogHeader>
        <form
          id="schedule-form"
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4"
          onSubmit={(event) => { event.preventDefault(); void submit() }}
        >
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="schedule-at">Interview</FieldLabel>
            <DateTimePicker
              id="schedule-at"
              value={local}
              onChange={(next) => {
                setLocal(next)
                setPastConfirmed(false)
              }}
              disabled={busy}
              placeholder="Pick a date"
              className="grid-cols-[minmax(0,1fr)_8.5rem]"
            />
            {error
              ? <FieldError>{error}</FieldError>
              : <FieldDescription className="text-xs">
                {iso ? formatBerlin(iso) : 'Date and start time.'}
              </FieldDescription>}
          </Field>
          {needsPastConfirm && (
            <div
              className="flex flex-col gap-2.5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200"
              data-testid="schedule-past-warning"
            >
              <div className="flex items-start gap-2">
                <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <p>
                  {beforeSubmitted && application.submitted_at
                    ? `This date is before the application was submitted (${formatBerlin(application.submitted_at)}).`
                    : 'This interview date is in the past.'}
                </p>
              </div>
              <label htmlFor="schedule-past-confirm" className="flex cursor-pointer items-center gap-2 text-foreground">
                <Checkbox
                  id="schedule-past-confirm"
                  data-testid="schedule-past-confirm"
                  checked={pastConfirmed}
                  onCheckedChange={(checked) => setPastConfirmed(checked === true)}
                  disabled={busy}
                />
                <span>I confirm this interview date is intentional.</span>
              </label>
            </div>
          )}
          <Field>
            <FieldLabel htmlFor="schedule-co">Co-interviewers <span className="font-normal text-muted-foreground">(optional)</span></FieldLabel>
            <CoInterviewerSelect
              value={coIds}
              onChange={setCoIds}
              members={context?.interviewers ?? []}
              ownId={context?.viewer.member_id ?? null}
              disabled={busy || !context}
            />
            <FieldDescription className="text-xs">Members with recruiting access, up to {RECRUITING_MAX_CO_INTERVIEWERS}.</FieldDescription>
          </Field>
        </form>
        <DialogFooter className="m-0 shrink-0 rounded-b-xl px-5 py-4">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          <Button type="submit" form="schedule-form" disabled={busy || (needsPastConfirm && !pastConfirmed)} data-testid="schedule-confirm">
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? 'Saving…' : reschedule ? 'Reschedule' : 'Schedule'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export type EarlyInterviewDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  application: Pick<RecruitingApplicationListItem, 'id' | 'full_name' | 'interview_at'>
  onReschedule: () => void
  onConfirm: (interviewedAt: string) => Promise<boolean | void>
}

/** Confirmation when marking an application interviewed before its scheduled future slot (R11). */
export function EarlyInterviewDialog({ open, onOpenChange, application, onReschedule, onConfirm }: EarlyInterviewDialogProps) {
  const [local, setLocal] = useState(() => isoToBerlinLocal(new Date().toISOString()))
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const iso = berlinLocalToIso(local)
  const error = attempted && !iso ? 'Pick the actual interview date and time.' : null

  async function submit() {
    setAttempted(true)
    if (!iso) return
    setBusy(true)
    try {
      const done = await onConfirm(iso)
      if (done !== false) onOpenChange(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next) }}>
      <DialogContent className="flex max-h-[90dvh] max-w-md flex-col gap-0 overflow-hidden p-0" showCloseButton={!busy} data-testid="early-interview-dialog">
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <DialogTitle>Interview is still in the future</DialogTitle>
          <DialogDescription>
            {application.full_name}&apos;s interview is scheduled for{' '}
            {application.interview_at ? formatBerlin(application.interview_at) : 'a future time'}.
            Did it happen earlier, or do you want to reschedule it?
          </DialogDescription>
        </DialogHeader>
        <form
          id="early-interview-form"
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4"
          onSubmit={(event) => { event.preventDefault(); void submit() }}
        >
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="early-interview-at">Actual interview date &amp; time</FieldLabel>
            <DateTimePicker
              id="early-interview-at"
              value={local}
              onChange={setLocal}
              disabled={busy}
              placeholder="Pick actual date"
              className="grid-cols-[minmax(0,1fr)_8.5rem]"
            />
            {error
              ? <FieldError>{error}</FieldError>
              : <FieldDescription className="text-xs">
                {iso ? `${formatBerlin(iso)} (Europe/Berlin)` : 'German time (Europe/Berlin).'}
              </FieldDescription>}
          </Field>
        </form>
        <DialogFooter className="m-0 shrink-0 flex-wrap gap-2 rounded-b-xl px-5 py-4">
          <Button type="button" variant="outline" onClick={onReschedule} disabled={busy} data-testid="early-interview-reschedule">
            Reschedule
          </Button>
          <Button type="submit" form="early-interview-form" disabled={busy} data-testid="early-interview-confirm">
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? 'Saving…' : 'Record earlier interview'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
