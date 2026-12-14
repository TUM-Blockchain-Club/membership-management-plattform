'use client'

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CircleAlertIcon, InfoIcon } from 'lucide-react'
import { DateTimePicker } from '@/components/date-picker'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { RecruitingApiError, RecruitingCycle } from '@/lib/recruiting/types'
import {
  berlinLocalToIso,
  CYCLE_NAME_MAX_LENGTH,
  cycleIdFor,
  cycleNameFor,
  isoToBerlinLocal,
  suggestNextSeason,
  validateCycleId,
  validateCycleName,
  validateCycleWindow,
  type CycleField,
  type RecruitingSeason,
} from './cycleForm'

type DateField = 'opens_at' | 'closes_at' | 'screening_due_at'

// The date picker defaults a new date to 12:00; these are the usual times instead.
const DEFAULT_TIME: Record<DateField, string> = { opens_at: '09:00', closes_at: '23:59', screening_due_at: '23:59' }

const DATE_FIELDS: { field: DateField; label: string; description: string }[] = [
  { field: 'opens_at', label: 'Applications open', description: 'The website shows the Apply buttons, pop-up and countdown from this moment.' },
  { field: 'closes_at', label: 'Applications close', description: 'Last moment to apply. Later submissions are refused; you can still add late applicants manually.' },
  { field: 'screening_due_at', label: 'Screening deadline', description: 'By then every application should have its 2 reviews. Shown on the dashboard.' },
]

/**
 * Create or edit a semester. Used by the Settings page (create and edit) and by the semester
 * selector / empty state (create only). Both need `manage_cycles` (every Board Member).
 *
 * Create proposes the semester after the latest existing one and always names it by the pattern
 * (`SoSe 27`, `WiSe 27/28`); the name is not editable there. Edit keeps the stored name as it is
 * unless someone changes it by hand.
 */
export function CycleDialog({
  mode,
  cycle,
  cycles,
  onClose,
  onSaved,
}: {
  mode: 'create' | 'edit'
  cycle?: RecruitingCycle
  cycles: RecruitingCycle[]
  onClose: () => void
  onSaved: (cycle: RecruitingCycle) => void
}) {
  const suggestion = useMemo(() => suggestNextSeason(cycles.map((item) => item.id)), [cycles])
  const [season, setSeason] = useState<RecruitingSeason>(suggestion.season)
  const [year, setYear] = useState(String(suggestion.year))
  // Edit mode only: create derives the name from season and year.
  const [editedName, setEditedName] = useState(cycle?.name ?? '')
  const [dates, setDates] = useState<Record<DateField, string>>({
    opens_at: isoToBerlinLocal(cycle?.opens_at),
    closes_at: isoToBerlinLocal(cycle?.closes_at),
    screening_due_at: isoToBerlinLocal(cycle?.screening_due_at),
  })
  const [automation, setAutomation] = useState(cycle?.automation_enabled ?? true)
  const [attempted, setAttempted] = useState(false)
  const [openedAt] = useState(() => Date.now())
  const [saving, setSaving] = useState(false)
  const [serverError, setServerError] = useState<{ message: string; field?: string } | null>(null)

  const yearNumber = Number(year)
  const yearValid = /^\d{4}$/.test(year) && yearNumber >= 2020 && yearNumber <= 2099
  const id = mode === 'edit' ? cycle!.id : yearValid ? cycleIdFor(season, yearNumber) : ''
  const name = mode === 'edit' ? editedName : yearValid ? cycleNameFor(season, yearNumber) : ''
  const isoDates = {
    opens_at: berlinLocalToIso(dates.opens_at),
    closes_at: berlinLocalToIso(dates.closes_at),
    screening_due_at: berlinLocalToIso(dates.screening_due_at),
  }

  const problems = useMemo(() => {
    const result: Partial<Record<CycleField | 'year', string>> = {}
    if (mode === 'create') {
      if (!yearValid) result.year = 'Enter a year between 2020 and 2099.'
      else {
        const idProblem = validateCycleId(id, cycles)
        if (idProblem) result.year = idProblem.message
      }
    }
    if (mode === 'edit') {
      const nameProblem = validateCycleName(name)
      if (nameProblem) result.name = nameProblem.message
    }
    const windowProblem = validateCycleWindow(isoDates, cycles, mode === 'edit' ? cycle!.id : id)
    if (windowProblem) result[windowProblem.field] = windowProblem.message
    return result
    // isoDates is derived from dates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, yearValid, id, cycles, name, dates, cycle])

  const allDatesSet = Boolean(isoDates.opens_at && isoDates.closes_at && isoDates.screening_due_at)
  const show = (field: CycleField | 'year') => {
    const message = problems[field]
    if (!message) return null
    // "Choose a date" only after a save attempt; order and overlap problems as soon as they exist.
    if (!attempted && ['opens_at', 'closes_at', 'screening_due_at'].includes(field) && !allDatesSet) return null
    return message
  }
  const valid = Object.keys(problems).length === 0
  const changed = mode === 'create' || !cycle || (
    isoDates.opens_at !== new Date(cycle.opens_at).toISOString()
    || isoDates.closes_at !== new Date(cycle.closes_at).toISOString()
    || isoDates.screening_due_at !== new Date(cycle.screening_due_at).toISOString()
    || name.trim() !== cycle.name
    || automation !== cycle.automation_enabled
  )
  const closesInPast = isoDates.closes_at !== null && Date.parse(isoDates.closes_at) < openedAt

  function chooseSeason(nextSeason: RecruitingSeason, nextYear: string) {
    setSeason(nextSeason)
    setYear(nextYear)
  }

  function setDate(field: DateField, value: string) {
    setServerError(null)
    setDates((previous) => {
      const next = !previous[field] && value.endsWith('T12:00') ? `${value.slice(0, 10)}T${DEFAULT_TIME[field]}` : value
      return { ...previous, [field]: next }
    })
  }

  async function submit() {
    setAttempted(true)
    if (!valid || saving || !changed) return
    setSaving(true)
    setServerError(null)
    try {
      // Create sends only the id; the server derives the name from it.
      const body = {
        ...(mode === 'create' ? { id } : { name: name.trim() }),
        opens_at: isoDates.opens_at,
        closes_at: isoDates.closes_at,
        screening_due_at: isoDates.screening_due_at,
        automation_enabled: automation,
      }
      const response = await fetch(mode === 'create' ? '/api/recruiting/cycles' : `/api/recruiting/cycles/${encodeURIComponent(cycle!.id)}`, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await response.json().catch(() => null) as { ok: true; cycle: RecruitingCycle } | RecruitingApiError | null
      if (!response.ok || !result?.ok) {
        setServerError(result && !result.ok ? { message: result.message, field: result.field } : { message: 'The semester could not be saved. Please try again.' })
        return
      }
      toast.success(mode === 'create'
        ? `${result.cycle.name} created. The website follows the new dates within a minute.`
        : `${result.cycle.name} updated. The website follows the new dates within a minute.`)
      onSaved(result.cycle)
    } catch {
      setServerError({ message: 'Network error. Nothing was saved; try again.' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose() }}>
      <DialogContent className="flex max-h-[90dvh] max-w-xl flex-col gap-0 overflow-hidden p-0" showCloseButton={!saving} data-testid="cycle-dialog">
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12">
          <DialogTitle>{mode === 'create' ? 'New semester' : `Edit ${cycle!.name}`}</DialogTitle>
          <DialogDescription>
            All times are German time (Europe/Berlin). Only one semester can take applications at a time.
          </DialogDescription>
        </DialogHeader>

        <form
          id="cycle-form"
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4"
          onSubmit={(event) => { event.preventDefault(); void submit() }}
        >
          {mode === 'create' && (
            <div className="grid gap-4 sm:grid-cols-[auto_minmax(0,8rem)]">
              <Field>
                <FieldLabel id="cycle-season-label">Semester</FieldLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={season}
                  onValueChange={(value) => { if (value) chooseSeason(value as RecruitingSeason, year) }}
                  aria-labelledby="cycle-season-label"
                >
                  <ToggleGroupItem value="wise" className="px-3">Winter</ToggleGroupItem>
                  <ToggleGroupItem value="sose" className="px-3">Summer</ToggleGroupItem>
                </ToggleGroup>
              </Field>
              <Field data-invalid={Boolean(show('year')) || undefined}>
                <FieldLabel htmlFor="cycle-year">Year</FieldLabel>
                <Input
                  id="cycle-year"
                  inputMode="numeric"
                  value={year}
                  maxLength={4}
                  onChange={(event) => chooseSeason(season, event.target.value.replace(/\D/g, ''))}
                  aria-invalid={Boolean(show('year')) || undefined}
                />
              </Field>
              <div className="sm:col-span-2">
                {show('year')
                  ? <FieldError>{show('year')}</FieldError>
                  : <FieldDescription className="text-xs">Id <code className="font-mono">{id || '–'}</code>. A winter semester starts in the year you enter.</FieldDescription>}
              </div>
            </div>
          )}

          {mode === 'create' ? (
            <Field>
              <FieldLabel htmlFor="cycle-name">Name</FieldLabel>
              <Input id="cycle-name" value={name || '–'} readOnly className="bg-muted/40" />
              <FieldDescription className="text-xs">
                Set by the semester (SoSe 27, WiSe 27/28, …). Shown on the website and in emails as {'{{cycle_name}}'}.
              </FieldDescription>
            </Field>
          ) : (
            <Field data-invalid={Boolean(show('name')) || undefined}>
              <FieldLabel htmlFor="cycle-name">Name</FieldLabel>
              <Input
                id="cycle-name"
                value={editedName}
                maxLength={CYCLE_NAME_MAX_LENGTH}
                onChange={(event) => setEditedName(event.target.value)}
                aria-invalid={Boolean(show('name')) || undefined}
              />
              {show('name') ? <FieldError>{show('name')}</FieldError> : <FieldDescription className="text-xs">Shown on the website and in emails as {'{{cycle_name}}'}.</FieldDescription>}
            </Field>
          )}

          {DATE_FIELDS.map(({ field, label, description }) => {
            const message = show(field) ?? (serverError?.field === field ? serverError.message : null)
            return (
              <Field key={field} data-invalid={Boolean(message) || undefined}>
                <FieldLabel htmlFor={`cycle-${field}`}>{label}</FieldLabel>
                <DateTimePicker id={`cycle-${field}`} value={dates[field]} onChange={(value) => setDate(field, value)} disabled={saving} placeholder="Pick a date" className="grid-cols-[minmax(0,1fr)_9.5rem]" />
                {message ? <FieldError>{message}</FieldError> : <FieldDescription className="text-xs">{description}</FieldDescription>}
              </Field>
            )
          })}

          <Field orientation="horizontal" className="items-start rounded-lg border border-border p-3">
            <FieldContent>
              <FieldLabel htmlFor="cycle-automation">Automatic emails</FieldLabel>
              <FieldDescription className="text-xs">
                Confirmation emails (with the withdraw link) after each application, the invite, acceptance and rejection emails, and follow-ups 4 and 8 days after an unanswered invite or acceptance. Turn it off for imported or test semesters: everything else works, but no emails go out.
              </FieldDescription>
            </FieldContent>
            <Switch id="cycle-automation" checked={automation} onCheckedChange={setAutomation} disabled={saving} />
          </Field>

          {closesInPast && !show('closes_at') && (
            <Alert>
              <InfoIcon />
              <AlertDescription>The closing time is in the past, so this semester will not accept applications on the website.</AlertDescription>
            </Alert>
          )}
          {serverError && !DATE_FIELDS.some(({ field }) => field === serverError.field) && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertDescription>{serverError.message}</AlertDescription>
            </Alert>
          )}
        </form>

        <DialogFooter className="m-0 shrink-0 rounded-b-xl px-5 py-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" form="cycle-form" disabled={saving || !changed || (attempted && !valid)}>
            {saving && <Spinner data-icon="inline-start" />}
            {mode === 'create' ? (saving ? 'Creating…' : 'Create semester') : (saving ? 'Saving…' : 'Save dates')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
