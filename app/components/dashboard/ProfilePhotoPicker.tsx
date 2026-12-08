'use client'

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { CameraIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { openPhoto } from '@/lib/profile-photo'

// Loaded on first use so the cropper adds nothing to the profile and member pages.
const PhotoCropDialog = dynamic(() => import('./PhotoCropDialog').then((mod) => mod.PhotoCropDialog))

/** "Change photo" button: choose a file, crop it, then hand back the cropped photo. */
export function ProfilePhotoPicker({
  onPhotoReady,
}: {
  /** The cropped JPEG to upload on save, and a data URL to preview it. */
  onPhotoReady: (photo: File, previewUrl: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [chosen, setChosen] = useState<{ file: File; url: string } | null>(null)
  // Converting a HEIC photo takes a few seconds.
  const [opening, setOpening] = useState(false)

  // Release the local object URL once the photo is replaced, cropped or dismissed.
  useEffect(() => () => {
    if (chosen) URL.revokeObjectURL(chosen.url)
  }, [chosen])

  async function choose(file: File) {
    setOpening(true)
    try {
      const photo = await openPhoto(file)
      setChosen({ file: photo, url: URL.createObjectURL(photo) })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the photo.')
    } finally {
      setOpening(false)
    }
  }

  function finish(photo: File) {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') onPhotoReady(photo, reader.result)
      setChosen(null)
    }
    reader.readAsDataURL(photo)
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={opening}
        onClick={() => inputRef.current?.click()}
        className="text-xs"
      >
        {opening
          ? <Spinner data-icon="inline-start" />
          : <CameraIcon data-icon="inline-start" />
        }
        {opening ? 'Opening…' : 'Change photo'}
      </Button>
      <input
        ref={inputRef}
        type="file"
        // Some systems do not count HEIC as an image type.
        accept="image/*,.heic,.heif"
        className="sr-only"
        tabIndex={-1}
        aria-label="Choose a profile photo"
        onChange={(event) => {
          const file = event.target.files?.[0]
          // Clear the input so choosing the same file again reopens the cropper.
          event.target.value = ''
          if (file) void choose(file)
        }}
      />
      {chosen && (
        <PhotoCropDialog
          file={chosen.file}
          imageUrl={chosen.url}
          onCancel={() => setChosen(null)}
          onCropped={finish}
        />
      )}
    </>
  )
}
