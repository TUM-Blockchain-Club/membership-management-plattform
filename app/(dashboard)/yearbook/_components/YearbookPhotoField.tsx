'use client'

import { useEffect, useId, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { ImagePlusIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { openPhoto } from '@/lib/profilePhoto'
import { cn } from '@/lib/utils'
import { prepareYearbookPhoto } from './yearbookPhoto'

// Loaded on first use so the cropper adds nothing until a member crops their yearbook portrait.
const PhotoCropDialog = dynamic(() =>
  import('@/components/dashboard/PhotoCropDialog').then((mod) => mod.PhotoCropDialog),
)

export type YearbookPhotoValue = {
  /** Newly chosen photo (cropped when cropPortrait is enabled, otherwise original pixel dimensions). */
  file: File | null
  /** Object URL for previewing `file`; owned and revoked by YearbookPhotoField. */
  previewUrl: string | null
  /** The saved photo should be removed. */
  removed: boolean
}

export const EMPTY_PHOTO_VALUE: YearbookPhotoValue = { file: null, previewUrl: null, removed: false }

/** Photo picker with natural-aspect preview, drag-and-drop and optional square portrait cropper. */
export function YearbookPhotoField({
  label,
  description,
  currentUrl,
  value,
  onChange,
  onError,
  disabled,
  cropPortrait = false,
  previewMaxHeightClass = 'max-h-52',
}: {
  label: string
  description?: string
  currentUrl: string | null
  value: YearbookPhotoValue
  onChange: (value: YearbookPhotoValue) => void
  onError: (message: string) => void
  disabled?: boolean
  /** When true, opens the member portrait cropper before accepting the chosen photo. */
  cropPortrait?: boolean
  previewMaxHeightClass?: string
}) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [preparing, setPreparing] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [pendingCrop, setPendingCrop] = useState<{ file: File; url: string } | null>(null)
  const [dimensions, setDimensions] = useState<{ url: string; width: number; height: number } | null>(null)
  const latestPreview = useRef<string | null>(null)

  useEffect(() => {
    latestPreview.current = value.previewUrl
  }, [value.previewUrl])

  // Release the last local preview when the field goes away.
  useEffect(
    () => () => {
      if (latestPreview.current) URL.revokeObjectURL(latestPreview.current)
    },
    [],
  )

  // Release the temporary cropper object URL once replaced, confirmed or dismissed.
  useEffect(
    () => () => {
      if (pendingCrop) URL.revokeObjectURL(pendingCrop.url)
    },
    [pendingCrop],
  )

  const shownUrl = value.previewUrl ?? (value.removed ? null : currentUrl)
  const shownDimensions = shownUrl && dimensions?.url === shownUrl ? dimensions : null
  const interactive = !disabled && !preparing

  function replaceValue(next: YearbookPhotoValue) {
    if (value.previewUrl && value.previewUrl !== next.previewUrl) URL.revokeObjectURL(value.previewUrl)
    onChange(next)
  }

  async function handleFile(file: File | undefined) {
    if (!file || !interactive) return
    setPreparing(true)
    try {
      if (cropPortrait) {
        const readable = await openPhoto(file)
        setPendingCrop({ file: readable, url: URL.createObjectURL(readable) })
      } else {
        const prepared = await prepareYearbookPhoto(file)
        replaceValue({ file: prepared, previewUrl: URL.createObjectURL(prepared), removed: false })
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Could not use that photo.')
    } finally {
      setPreparing(false)
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  function handleCropped(photo: File) {
    replaceValue({ file: photo, previewUrl: URL.createObjectURL(photo), removed: false })
    setPendingCrop(null)
  }

  function handleDrop(event: React.DragEvent) {
    event.preventDefault()
    setDragging(false)
    if (!interactive) return
    const dropped = event.dataTransfer.files?.[0]
    if (dropped) void handleFile(dropped)
  }

  return (
    <Field className="gap-2">
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
        {shownUrl && !disabled && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!interactive}
              onClick={() => inputRef.current?.click()}
            >
              <RefreshCwIcon data-icon="inline-start" />
              Replace
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!interactive}
              onClick={() => replaceValue({ file: null, previewUrl: null, removed: Boolean(currentUrl) })}
            >
              <Trash2Icon data-icon="inline-start" />
              Remove
            </Button>
          </div>
        )}
      </div>

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept="image/*,.heic,.heif"
        className="sr-only"
        disabled={!interactive}
        onChange={(event) => void handleFile(event.target.files?.[0])}
      />

      {shownUrl ? (
        <div
          onDragOver={(event) => {
            if (!interactive) return
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={cn(
            'relative flex min-h-28 w-full flex-col items-center justify-center overflow-hidden rounded-xl border border-border bg-muted/25 p-2 transition-colors',
            dragging && 'border-primary bg-primary/5',
          )}
        >
          {/* Local object URLs and signed Supabase URLs cannot use next/image. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- shows a local blob preview or a signed URL. */}
          <img
            src={shownUrl}
            alt=""
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget
              if (naturalWidth > 0 && naturalHeight > 0) {
                setDimensions({ url: shownUrl, width: naturalWidth, height: naturalHeight })
              }
            }}
            className={cn('h-auto w-auto max-w-full rounded-md object-contain', previewMaxHeightClass)}
          />
          {preparing && (
            <div className="absolute inset-0 flex items-center justify-center bg-background/70">
              <Spinner />
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          disabled={!interactive}
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => {
            if (!interactive) return
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={cn(
            'group relative flex w-full items-center gap-3.5 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-3.5 text-left transition-colors outline-none',
            interactive &&
              'cursor-pointer hover:border-primary/60 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring',
            dragging && 'border-primary bg-primary/10',
            disabled && 'cursor-default opacity-60',
          )}
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors group-hover:text-foreground">
            {preparing ? <Spinner /> : <ImagePlusIcon className="size-4" />}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-sm font-medium text-foreground">
              {preparing
                ? 'Preparing photo…'
                : dragging
                  ? 'Drop photo to attach'
                  : disabled
                    ? 'No photo attached'
                    : 'Add photo'}
            </span>
            <span className="text-xs text-muted-foreground">
              {disabled
                ? 'The yearbook is read-only.'
                : cropPortrait
                  ? 'Click or drag & drop · Crop and zoom to fit'
                  : 'Click or drag & drop · Original dimensions preserved for print'}
            </span>
          </span>
        </button>
      )}

      {(description || shownDimensions) && (
        <FieldDescription className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs">
          <span>{description}</span>
          {shownDimensions && (
            <span className="tabular-nums text-muted-foreground/80">
              {shownDimensions.width} × {shownDimensions.height} px
            </span>
          )}
        </FieldDescription>
      )}

      {pendingCrop && (
        <PhotoCropDialog
          file={pendingCrop.file}
          imageUrl={pendingCrop.url}
          cropShape="rect"
          onCancel={() => setPendingCrop(null)}
          onCropped={handleCropped}
        />
      )}
    </Field>
  )
}
