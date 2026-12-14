'use client'

import { useState } from 'react'
import useSWR from 'swr'
import { isRecruitingPreview } from '../processing'
import { DownloadIcon, ExternalLinkIcon, FileWarningIcon } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import type { RecruitingCvStatus } from '@/lib/recruiting/constants'

type CvResponse = { ok: true; url: string; download_url: string; cv_status: RecruitingCvStatus }

async function loadCv(url: string): Promise<CvResponse> {
  const response = await fetch(url, { cache: 'no-store' })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) throw new Error(payload?.message ?? 'The CV could not be loaded.')
  return payload
}

const STATUS_NOTES: Partial<Record<RecruitingCvStatus, string>> = {
  pending_check: 'We’re preparing the PDF. Check back in a moment.',
  invalid: 'This upload could not be processed. Ask the applicant for a new PDF or DOCX file.',
}

export function CvViewer({ applicationId, status, onPrepared }: { applicationId: string; status: RecruitingCvStatus; onPrepared: () => void }) {
  const url = `/api/recruiting/applications/${applicationId}/cv`
  const [preparing, setPreparing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  async function prepare() {
    setPreparing(true)
    setFailure(null)
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'x-recruiting-intent': 'prepare-cv' } })
      const body = await response.json().catch(() => null)
      if (!response.ok || !body?.ok) throw new Error(body?.message ?? 'Could not prepare the PDF.')
      onPrepared()
    } catch (err) {
      setFailure(err instanceof Error ? err.message : 'Could not prepare the PDF.')
    } finally {
      setPreparing(false)
    }
  }

  // Signed URLs live 10 minutes; refresh before they expire while the tab stays open.
  const { data, error, isLoading } = useSWR(status === 'ok' ? url : null, loadCv, {
    refreshInterval: 8 * 60 * 1000,
    revalidateOnFocus: false,
  })
  if (status === 'pending_check' && isRecruitingPreview) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground" role="status">
          {preparing ? 'Preparing the PDF. The first file can take a few minutes.' : 'This preview needs a manual CV check. Only this file will be processed.'}
        </p>
        <Button type="button" disabled={preparing} onClick={prepare}>{preparing ? 'Preparing…' : 'Prepare PDF'}</Button>
        {failure && <Alert variant="destructive"><AlertDescription>{failure}</AlertDescription></Alert>}
      </div>
    )
  }
  if (STATUS_NOTES[status]) return <Alert><AlertDescription>{STATUS_NOTES[status]}</AlertDescription></Alert>
  if (status === 'missing') {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border px-4 py-10 text-center" data-testid="cv-missing">
        <FileWarningIcon className="size-6 text-muted-foreground" />
        <p className="text-sm font-medium">No CV</p>
        <p className="text-sm text-muted-foreground">This applicant has no CV on file.</p>
      </div>
    )
  }
  return (
    <div className="flex h-full min-h-[60vh] flex-col gap-2" data-testid="cv-viewer">
      {error && <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>}
      {isLoading && <Skeleton className="h-[60vh] w-full" />}
      {data && (
        <>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm"><a href={data.url} target="_blank" rel="noreferrer noopener"><ExternalLinkIcon data-icon="inline-start" />Open in new tab</a></Button>
            <Button asChild variant="outline" size="sm"><a href={data.download_url} rel="noreferrer noopener"><DownloadIcon data-icon="inline-start" />Download</a></Button>
          </div>
          <iframe title="CV" src={data.url} className="min-h-[60vh] w-full flex-1 rounded-lg bg-white ring-1 ring-border" />
        </>
      )}
    </div>
  )
}
