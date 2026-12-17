'use client'

import NextImage from 'next/image'
import { useRef,useTransition } from 'react'
import {
ImageIcon,UploadIcon
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
Card,
CardContent,
CardDescription,
CardHeader,
CardTitle,
} from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import type { LinkAnalyticsSummary } from '@/lib/server/linkAnalytics'
import { getLinkDisplayName,getLinkImageUrl } from './linkAnalyticsUtils'


export function LinkImageManager({
  link,
  onUpdated,
}: {
  link: LinkAnalyticsSummary
  onUpdated: (link: LinkAnalyticsSummary) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [isPending, startTransition] = useTransition()

  const upload = (file: File | undefined) => {
    if (!file) return

    startTransition(async () => {
      const formData = new FormData()
      formData.append('image', file)

      const response = await fetch(
        `/api/link-redirects/${link.definition.year}/${link.definition.slug}/image`,
        {
          method: 'POST',
          body: formData,
        }
      )

      const payload = (await response.json()) as {
        definition?: LinkAnalyticsSummary['definition']
        error?: string
      }

      if (!response.ok || !payload.definition) {
        toast.error(payload.error ?? 'Could not upload link image.')
        return
      }

      onUpdated({
        ...link,
        definition: payload.definition,
      })
      toast.success('Link image updated.')
    })
  }

  return (
    <Card className="border-white/10 bg-white/[0.03]">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-white">
          <ImageIcon data-icon="inline-start" />
          Link Image
        </CardTitle>
        <CardDescription>Optional visual reference for this QR placement.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]">
          {getLinkImageUrl(link) ? (
            <NextImage
              src={getLinkImageUrl(link) ?? ''}
              alt={`Uploaded image for ${getLinkDisplayName(link)}`}
              fill
              unoptimized
              className="object-cover"
            />
          ) : (
            <div className="flex flex-col items-center gap-3 text-white/40">
              <ImageIcon aria-hidden="true" />
              <p className="text-sm">No image uploaded</p>
            </div>
          )}
        </div>

        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          className="sr-only"
          onChange={(event) => {
            upload(event.target.files?.[0])
            event.currentTarget.value = ''
          }}
        />

        <Button
          type="button"
          variant="outline"
          onClick={() => inputRef.current?.click()}
          disabled={isPending}
        >
          {isPending ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}
          {link.definition.image_path ? 'Replace Image' : 'Upload Image'}
        </Button>
      </CardContent>
    </Card>
  )
}
