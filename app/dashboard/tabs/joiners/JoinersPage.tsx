'use client'

import { use, useEffect, useMemo, useRef, useState } from 'react'
import { UploadIcon, UserPlusIcon } from 'lucide-react'
import { DashboardContext } from '@/app/dashboard/DashboardContext'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { defaultSemesterForDate } from '@/lib/memberOptions'
import type {
  JoinerManualTask,
  JoinerPreviewResponse,
  JoinerProcessResult,
  JoinerResendPasswordResult,
  JoinerRowOverride,
} from '@/lib/joiners/types'
import { JoinerConfirmDialog } from './JoinerConfirmDialog'
import { JoinerRowCard } from './JoinerRowCard'
import { ManualTasksCard } from './ManualTasksCard'

const MAX_CSV_BYTES = 1_048_576

async function postJson<T>(
  url: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
    signal,
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload) {
    throw new Error(payload?.error || 'Request failed.')
  }
  return payload as T
}

export function JoinersPage() {
  const dashboard = use(DashboardContext)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const mountedRef = useRef(true)

  const [csvText, setCsvText] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [semesterJoined, setSemesterJoined] = useState(() =>
    defaultSemesterForDate(),
  )
  const [overrides, setOverrides] = useState<Record<string, JoinerRowOverride>>({})
  const [preview, setPreview] = useState<JoinerPreviewResponse | null>(null)
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({})
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [running, setRunning] = useState(false)
  const [activeSubmissionId, setActiveSubmissionId] = useState<string | null>(null)
  const [resultsById, setResultsById] = useState<Record<string, JoinerProcessResult>>({})
  const [resendingById, setResendingById] = useState<Record<string, boolean>>({})
  const [resendFeedbackById, setResendFeedbackById] = useState<Record<string, string>>({})

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const runPreview = async (
    nextCsv: string,
    nextSemester: string,
    nextOverrides: Record<string, JoinerRowOverride>,
    preserveSelection = false,
  ) => {
    setLoadingPreview(true)
    setPageError(null)
    try {
      const data = await postJson<JoinerPreviewResponse>('/api/joiners/preview', {
        csv: nextCsv,
        semesterJoined: nextSemester,
        overrides: nextOverrides,
      })
      if (!mountedRef.current) return
      setPreview(data)
      setSelectedIds((prev) => {
        const next: Record<string, boolean> = {}
        for (const row of data.rows) {
          if (row.state === 'replaced') continue
          if (!row.selectable) {
            next[row.submissionId] = false
          } else if (preserveSelection && row.submissionId in prev) {
            next[row.submissionId] = prev[row.submissionId]
          } else {
            next[row.submissionId] = row.selectedByDefault
          }
        }
        return next
      })
      return data
    } catch (err) {
      if (!mountedRef.current) return null
      setPreview(null)
      setPageError(err instanceof Error ? err.message : 'Could not read CSV file.')
      return null
    } finally {
      if (mountedRef.current) setLoadingPreview(false)
    }
  }

  const handleFileSelected = async (file: File | null) => {
    if (!file) return
    if (file.size > MAX_CSV_BYTES) {
      setPageError('CSV file is larger than 1 MB.')
      setPreview(null)
      return
    }
    const text = await file.text()
    setCsvText(text)
    setFileName(file.name)
    setOverrides({})
    setResultsById({})
    setResendFeedbackById({})
    await runPreview(text, semesterJoined, {}, false)
  }

  const handleApplyOverride = async (
    submissionId: string,
    nextOverride: JoinerRowOverride,
  ) => {
    if (!csvText) return
    const nextOverrides = { ...overrides, [submissionId]: nextOverride }
    setOverrides(nextOverrides)
    // Clear any stale post-run result for this row before re-previewing.
    setResultsById((prev) => {
      if (!(submissionId in prev)) return prev
      const copy = { ...prev }
      delete copy[submissionId]
      return copy
    })
    setResendFeedbackById((prev) => {
      if (!(submissionId in prev)) return prev
      const copy = { ...prev }
      delete copy[submissionId]
      return copy
    })
    const updated = await runPreview(csvText, semesterJoined, nextOverrides, true)
    const updatedRow = updated?.rows.find(
      (r) => r.submissionId === submissionId && r.state !== 'replaced',
    )
    if (updatedRow?.selectable) {
      setSelectedIds((prev) => ({ ...prev, [submissionId]: true }))
    }
  }

  const isRowEffectivelySelectable = (row: JoinerPreviewResponse['rows'][number]) => {
    if (row.state === 'replaced' || !row.selectable) return false
    const result = resultsById[row.submissionId]
    if (!result) return true
    return result.state === 'ready' || result.state === 'unfinished'
  }

  const selectedRows = useMemo(() => {
    if (!preview) return []
    return preview.rows
      .filter(
        (row) =>
          isRowEffectivelySelectable(row) &&
          selectedIds[row.submissionId] === true,
      )
      .map((row) => {
        const result = resultsById[row.submissionId]
        return result ? { ...row, steps: result.steps } : row
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, selectedIds, resultsById])

  const handleStartRun = async () => {
    if (!csvText || selectedRows.length === 0) return
    setConfirmOpen(false)
    setRunning(true)
    setPageError(null)

    for (const row of selectedRows) {
      // Closing / unmounting stops after the current request finishes.
      if (!mountedRef.current) break
      setActiveSubmissionId(row.submissionId)
      try {
        const result = await postJson<JoinerProcessResult>('/api/joiners/process', {
          csv: csvText,
          submissionId: row.submissionId,
          semesterJoined,
          override: overrides[row.submissionId],
        })
        if (!mountedRef.current) break
        setResultsById((prev) => ({ ...prev, [row.submissionId]: result }))
      } catch (err) {
        if (!mountedRef.current) break
        setResultsById((prev) => ({
          ...prev,
          [row.submissionId]: {
            submissionId: row.submissionId,
            memberId: row.memberId ?? null,
            fullName: row.fullName,
            clubEmail: row.clubEmail,
            state: 'unfinished',
            steps: row.steps,
            googleGroupsAdded: [],
            tallyInvited: false,
            manualTasks: [],
            canResendPassword: row.canResendPassword,
            error: err instanceof Error ? err.message : 'Request failed.',
          },
        }))
      }
    }

    if (mountedRef.current) {
      setActiveSubmissionId(null)
      setRunning(false)
    }
  }

  const handleResendPassword = async (
    rowKeySubmissionId: string,
    logSubmissionId: string,
    privateEmail?: string,
  ) => {
    setResendingById((prev) => ({ ...prev, [rowKeySubmissionId]: true }))
    setResendFeedbackById((prev) => ({ ...prev, [rowKeySubmissionId]: '' }))
    try {
      const res = await postJson<JoinerResendPasswordResult>(
        '/api/joiners/resend-password',
        { submissionId: logSubmissionId, privateEmail },
      )
      if (!mountedRef.current) return
      setResendFeedbackById((prev) => ({
        ...prev,
        [rowKeySubmissionId]: res.emailSent
          ? `New starting password sent to ${res.privateEmail}.`
          : res.error || 'Email not sent.',
      }))
    } catch (err) {
      if (!mountedRef.current) return
      setResendFeedbackById((prev) => ({
        ...prev,
        [rowKeySubmissionId]:
          err instanceof Error ? err.message : 'Could not resend password.',
      }))
    } finally {
      if (mountedRef.current) {
        setResendingById((prev) => ({ ...prev, [rowKeySubmissionId]: false }))
      }
    }
  }

  const manualTasks: JoinerManualTask[] = useMemo(() => {
    if (!preview) return []
    const items: JoinerManualTask[] = []
    for (const row of preview.rows) {
      if (row.state === 'replaced') continue
      const result = resultsById[row.submissionId]
      const source = result
        ? result.manualTasks
        : row.state === 'done'
          ? row.plannedManualTasks
          : []
      for (const task of source) {
        items.push({ ...task, memberName: task.memberName ?? row.fullName })
      }
    }
    return items
  }, [preview, resultsById])

  if (dashboard?.showAccessOverviewTab !== true) return null

  const summaryParts = preview
    ? [
        preview.counts.ready > 0 && `${preview.counts.ready} ready`,
        preview.counts.unfinished > 0 && `${preview.counts.unfinished} unfinished`,
        preview.counts.needs_decision > 0 &&
          `${preview.counts.needs_decision} needs a decision`,
        preview.counts.done > 0 && `${preview.counts.done} done`,
        preview.counts.already_member > 0 &&
          `${preview.counts.already_member} already a member`,
        preview.counts.cannot_be_used > 0 &&
          `${preview.counts.cannot_be_used} cannot be used`,
        preview.counts.replaced > 0 && `${preview.counts.replaced} replaced`,
      ].filter(Boolean)
    : []

  const accountsCount = selectedRows.filter(
    (r) => r.steps.googleAccount !== 'done',
  ).length
  const primaryButtonLabel =
    accountsCount > 0
      ? `Create ${accountsCount} ${accountsCount === 1 ? 'account' : 'accounts'}`
      : `Finish ${selectedRows.length} ${selectedRows.length === 1 ? 'joiner' : 'joiners'}`

  return (
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h2 className="flex items-center gap-3 text-2xl font-semibold tracking-tight sm:text-3xl">
            <UserPlusIcon className="size-7 text-primary" />
            New Joiners
          </h2>
          <p className="text-sm text-muted-foreground">
            Upload the Tally CSV export to preview club accounts, send sign-in instructions, and grant access. Re-uploading the same file safely finishes anything missing.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            className="sr-only"
            aria-label="Choose CSV"
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null
              void handleFileSelected(file)
              e.target.value = ''
            }}
          />
          <Button
            type="button"
            disabled={loadingPreview || running}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon className="mr-2 size-4" />
            Choose CSV
          </Button>
        </div>
      </header>

      <Card>
        <CardContent className="flex flex-wrap items-end justify-between gap-4 pt-6">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="joiner-semester-joined"
              className="text-xs font-medium text-muted-foreground"
            >
              Semester joined
            </label>
            <Input
              id="joiner-semester-joined"
              value={semesterJoined}
              disabled={running}
              onChange={(e) => setSemesterJoined(e.target.value)}
              className="w-36"
              placeholder="SS2027"
            />
          </div>
          {fileName && (
            <p className="text-xs text-muted-foreground">
              Loaded file: <span className="font-medium text-foreground">{fileName}</span>
            </p>
          )}
        </CardContent>
      </Card>

      {pageError && (
        <Alert variant="destructive">
          <AlertDescription>{pageError}</AlertDescription>
        </Alert>
      )}

      {loadingPreview && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          Checking joiners against the database and Google Workspace…
        </div>
      )}

      {preview && !loadingPreview && (
        <div className="flex flex-col gap-4">
          <p className="text-sm font-medium text-muted-foreground">
            {summaryParts.join(' · ') || 'No rows found'}
          </p>

          <div className="flex flex-col gap-3">
            {preview.rows.map((row) => {
              const isReplaced = row.state === 'replaced'
              const hasActiveSibling =
                isReplaced &&
                preview.rows.some(
                  (other) =>
                    other !== row &&
                    other.submissionId === row.submissionId &&
                    other.state !== 'replaced',
                )
              const testId = hasActiveSibling
                ? `joiner-row-${row.submissionId}-replaced-${row.rowNumber}`
                : `joiner-row-${row.submissionId}`
              const selectable = isRowEffectivelySelectable(row)
              return (
                <JoinerRowCard
                  key={`${row.submissionId}-${row.rowNumber}`}
                  row={row}
                  testId={testId}
                  selectable={selectable}
                  checked={!isReplaced && selectedIds[row.submissionId] === true}
                  override={isReplaced ? undefined : overrides[row.submissionId]}
                  running={running}
                  isActiveRow={!isReplaced && activeSubmissionId === row.submissionId}
                  result={isReplaced ? undefined : resultsById[row.submissionId]}
                  resending={!isReplaced && resendingById[row.submissionId] === true}
                  resendFeedback={isReplaced ? undefined : resendFeedbackById[row.submissionId]}
                  onToggle={(val) =>
                    setSelectedIds((prev) => ({
                      ...prev,
                      [row.submissionId]: val,
                    }))
                  }
                  onApplyOverride={handleApplyOverride}
                  onResendPassword={handleResendPassword}
                />
              )
            })}
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              disabled={selectedRows.length === 0 || running}
              onClick={() => setConfirmOpen(true)}
            >
              {running ? 'Running…' : primaryButtonLabel}
            </Button>
          </div>
        </div>
      )}

      <ManualTasksCard tasks={manualTasks} />

      <JoinerConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        selectedRows={selectedRows}
        semesterJoined={semesterJoined}
        onConfirm={handleStartRun}
      />
    </section>
  )
}
