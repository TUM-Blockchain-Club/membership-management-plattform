'use client'

import { useEffect, useMemo, useState } from 'react'
import { NftPreview } from '@/components/shared/NftPreview'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { NftStatusSectionsProps } from './types'

type PreviewInput = { file: File; displayName: string; funFacts: string }
type PreviewResult = { input: PreviewInput; url: string } | { input: PreviewInput; error: string }

export function NftStatusPreview({ state }: NftStatusSectionsProps) {
  const {
    displayName,
    existingRequest,
    existingRequestImageUrl,
    funFacts,
    hasMintedNft,
    selectedFile,
    setSummaryImageFailed,
    summaryImageFailed,
  } = state
  const [result, setResult] = useState<PreviewResult | null>(null)
  const [attempt, setAttempt] = useState(0)
  const draftInput = useMemo(
    () => (selectedFile && displayName.trim() ? { file: selectedFile, displayName, funFacts } : null),
    [selectedFile, displayName, funFacts],
  )
  const activeResult = result?.input === draftInput ? result : null
  const draftUrl = activeResult && 'url' in activeResult ? activeResult.url : null
  const draftError = activeResult && 'error' in activeResult ? activeResult.error : null
  const mintedUrl = hasMintedNft && !summaryImageFailed ? existingRequestImageUrl : null

  useEffect(() => {
    if (!draftInput) return

    const controller = new AbortController()
    let objectUrl: string | null = null
    const timer = setTimeout(async () => {
      try {
        objectUrl = await renderDraft(draftInput, controller.signal)
        if (controller.signal.aborted) {
          URL.revokeObjectURL(objectUrl)
          return
        }

        setResult({ input: draftInput, url: objectUrl })
      } catch (error) {
        if (controller.signal.aborted) return
        setResult({
          input: draftInput,
          error: error instanceof Error ? error.message : 'Could not render preview.',
        })
      }
    }, 700)

    return () => {
      clearTimeout(timer)
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [draftInput, attempt])

  return (
    <aside
      aria-label="NFT artwork"
      className="mx-auto w-full max-w-56 self-start @min-[49rem]:sticky @min-[49rem]:top-16 @min-[49rem]:col-start-2 @min-[49rem]:row-start-1 @min-[49rem]:max-w-none"
    >
      <NftPreview
        imageUrl={draftUrl ?? mintedUrl}
        displayName={draftUrl ? displayName : existingRequest?.display_name}
        draft={Boolean(draftUrl)}
        loading="eager"
        onImageError={draftUrl ? undefined : () => setSummaryImageFailed(true)}
      />
      {draftError ? (
        <Alert variant="destructive" className="mt-2">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>{draftError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setResult(null)
                setAttempt((value) => value + 1)
              }}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        (selectedFile || (hasMintedNft && !mintedUrl)) && (
          <div aria-live="polite" className="mt-2 text-center text-xs text-muted-foreground">
            {draftUrl ? (
              'Private draft'
            ) : draftInput ? (
              <span className="inline-flex items-center gap-2">
                <Spinner />
                Preparing your preview…
              </span>
            ) : selectedFile ? (
              'Enter a display name to see your preview.'
            ) : hasMintedNft && !mintedUrl ? (
              'Your NFT is minted. The artwork is temporarily unavailable.'
            ) : null}
          </div>
        )
      )}
    </aside>
  )
}

async function renderDraft({ file, displayName, funFacts }: PreviewInput, signal: AbortSignal) {
  if (file.size > 3_000_000) throw new Error('Choose an image smaller than 3 MB for the preview.')

  const body = new FormData()
  body.set('picture', file)
  body.set('displayName', displayName)
  body.set('funFacts', funFacts)

  const response = await fetch('/api/nft-requests/draft-preview', { method: 'POST', body, signal })
  if (!response.ok) throw new Error(await response.text())
  return URL.createObjectURL(await response.blob())
}
