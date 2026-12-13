'use client'

// "Schedule interview" / "Reschedule": interview date and time in German time plus optional
// co-interviewers (members with recruiting access, at most 5).
import { useEffect, useMemo, useState } from 'react'
import { CheckIcon, ChevronsUpDownIcon, XIcon } from 'lucide-react'
import { DateTimePicker } from '@/components/date-picker'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import type { RecruitingApplicationListItem, RecruitingMemberSummary } from '@/lib/recruiting/types'
import { berlinLocalToIso, formatBerlin, isoToBerlinLocal } from '../settings/cycleForm'
import { RECRUITING_MAX_CO_INTERVIEWERS, type RecruitingActionPayload } from './actionModel'
import { useActionContext } from './useRecruitingAction'
import { cn } from '@/lib/utils'

export type ScheduleDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  application: Pick<RecruitingApplicationListItem, 'id' | 'full_name' | 'interview_at' | 'co_interviewer_member_ids' | 'stage'>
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
  const [local, setLocal] = useState('')
  const [coIds, setCoIds] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const reschedule = application.stage === 'scheduled'

  useEffect(() => {
    if (!open) return
    setLocal(isoToBerlinLocal(application.interview_at))
    setCoIds(application.co_interviewer_member_ids ?? [])
    setAttempted(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset when (re)opened
  }, [open, application.id])

  const iso = berlinLocalToIso(local)
  const inPast = iso !== null && Date.parse(iso) < Date.now() - 60 * 60 * 1000
  const error = attempted && !iso ? 'Pick the interview date and time.' : null

  async function submit() {
    setAttempted(true)
    if (!iso) return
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
            <DateTimePicker id="schedule-at" value={local} onChange={setLocal} disabled={busy} placeholder="Pick a date" className="grid-cols-[minmax(0,1fr)_8.5rem]" />
            {error
              ? <FieldError>{error}</FieldError>
              : <FieldDescription className="text-xs">
                {iso ? formatBerlin(iso) : 'Date and start time.'}
                {inPast ? ' This is in the past.' : ''}
              </FieldDescription>}
          </Field>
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
          <Button type="submit" form="schedule-form" disabled={busy} data-testid="schedule-confirm">
            {busy && <Spinner data-icon="inline-start" />}
            {busy ? 'Saving…' : reschedule ? 'Reschedule' : 'Schedule'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
