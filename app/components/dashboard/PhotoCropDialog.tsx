'use client'

import { useState } from 'react'
import Cropper, { type Area, type Point } from 'react-easy-crop'
import { CheckIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { cropProfilePhoto } from '@/lib/profile-photo'

const MAX_ZOOM = 4

/** Lets the member position and zoom a chosen photo before it replaces their portrait. */
export function PhotoCropDialog({
  file,
  imageUrl,
  cropShape = 'round',
  onCancel,
  onCropped,
}: {
  file: File
  imageUrl: string
  cropShape?: 'round' | 'rect'
  onCancel: () => void
  onCropped: (photo: File) => void
}) {
  const [crop, setCrop] = useState<Point>({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [area, setArea] = useState<Area | null>(null)
  const [cropping, setCropping] = useState(false)

  async function confirm() {
    if (!area) return
    setCropping(true)
    try {
      onCropped(await cropProfilePhoto(file, area))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not prepare the photo.')
      setCropping(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel() }}>
      {/* No zoom-in on open: the cropper measures itself once, and a scaled box would shift the crop. */}
      <DialogContent className="max-w-md data-open:[--tw-enter-scale:1]!">
        <DialogHeader>
          <DialogTitle>Crop photo</DialogTitle>
          <DialogDescription>
            Drag to position your face and zoom to fit. The photo is uploaded when you save.
          </DialogDescription>
        </DialogHeader>

        <div className="relative h-[min(20rem,45dvh)] overflow-hidden rounded-lg bg-black">
          <Cropper
            image={imageUrl}
            crop={crop}
            zoom={zoom}
            maxZoom={MAX_ZOOM}
            aspect={1}
            cropShape={cropShape}
            showGrid={cropShape === 'rect'}
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropComplete={(_, pixels) => setArea(pixels)}
          />
        </div>

        <label className="flex items-center gap-3 text-sm text-muted-foreground">
          Zoom
          <input
            type="range"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
            className="w-full accent-primary"
          />
        </label>

        <DialogFooter className="border-border bg-muted/30">
          <Button type="button" variant="outline" onClick={onCancel} disabled={cropping}>
            Cancel
          </Button>
          <Button type="button" onClick={confirm} disabled={!area || cropping}>
            {cropping
              ? <Spinner data-icon="inline-start" />
              : <CheckIcon data-icon="inline-start" />
            }
            Use photo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
