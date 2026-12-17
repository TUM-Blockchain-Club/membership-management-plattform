'use client'

import { useRef } from 'react'
import {
ImageIcon,RefreshCwIcon,Trash2Icon,
UploadIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
Empty,
EmptyDescription,
EmptyHeader,
EmptyMedia,
EmptyTitle,
} from '@/components/ui/empty'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Spinner } from '@/components/ui/spinner'
import type { NewsletterAsset } from './types'
import 'grapesjs/dist/css/grapes.min.css'
import './grapesDark.css'
import { formatBytes } from './newsletterFormat'


export function AssetLibrary({
  assets,
  loading,
  uploading,
  onDelete,
  onInsert,
  onRefresh,
  onUpload,
}: {
  assets: NewsletterAsset[]
  loading: boolean
  uploading: boolean
  onDelete: (asset: NewsletterAsset) => void
  onInsert: (asset: NewsletterAsset) => void
  onRefresh: () => void
  onUpload: (file: File) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <Button type="button" variant="outline" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}
          Upload
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" disabled={loading} onClick={onRefresh}>
          {loading ? <Spinner /> : <RefreshCwIcon />}
          <span className="sr-only">Refresh assets</span>
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/gif,image/webp"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0]
            if (file) onUpload(file)
            event.target.value = ''
          }}
        />
      </div>

      {loading && assets.length === 0 ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Loading assets
        </div>
      ) : assets.length === 0 ? (
        <Empty className="min-h-32">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ImageIcon />
            </EmptyMedia>
            <EmptyTitle>No images yet</EmptyTitle>
            <EmptyDescription>Upload email-ready images for reuse in campaigns.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ScrollArea className="h-80">
          <div className="grid grid-cols-2 gap-2 pr-3">
            {assets.map((asset) => (
              <div key={asset.path} className="overflow-hidden rounded-lg border bg-muted/20">
                <Button
                  type="button"
                  variant="ghost"
                  className="h-auto w-full rounded-none bg-background p-2"
                  onClick={() => onInsert(asset)}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- previews uploaded newsletter assets by their public URL. */}
                  <img
                    src={asset.src}
                    alt={asset.name}
                    className="h-20 w-full rounded-md object-contain"
                  />
                </Button>
                <div className="flex items-start justify-between gap-1 p-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium">{asset.name}</p>
                    <p className="text-xs text-muted-foreground">{formatBytes(asset.size)}</p>
                  </div>
                  <Button type="button" variant="ghost" size="icon-sm" onClick={() => onDelete(asset)}>
                    <Trash2Icon />
                    <span className="sr-only">Delete asset</span>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>
      )}
    </div>
  )
}
