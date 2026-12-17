'use client'

import NextImage from 'next/image'
import { useEffect,useRef,useState } from 'react'
import QRCode from 'qrcode'
import {
DownloadIcon,QrCodeIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
Card,
CardContent,
CardDescription,
CardHeader,
CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import type { LinkAnalyticsSummary } from '@/lib/server/linkAnalytics'


export type QrBackground = 'white' | 'transparent'

export const QR_EXPORT_SIZE = 1440
export const QR_PREVIEW_SIZE = 320
export const QR_LOGO_SIZE = QR_EXPORT_SIZE / 5
export const QR_LOGO_PADDING = QR_EXPORT_SIZE / 36
export const QR_LOGO_RADIUS = QR_EXPORT_SIZE / 20

export function QrGenerator({ link }: { link: LinkAnalyticsSummary }) {
  const exportCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const [background, setBackground] = useState<QrBackground>('white')
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [rendering, setRendering] = useState(true)

  useEffect(() => {
    let cancelled = false

    async function renderQr() {
      const canvas = document.createElement('canvas')

      setRendering(true)
      setPreviewUrl(null)

      await QRCode.toCanvas(canvas, link.url, {
        width: QR_EXPORT_SIZE,
        margin: 2,
        errorCorrectionLevel: 'H',
        color: {
          dark: '#111111',
          light: background === 'white' ? '#ffffffff' : '#00000000',
        },
      })

      if (cancelled) return

      const context = canvas.getContext('2d')
      if (!context) return

      const logo = new Image()
      logo.src = '/images/brand/tbc-logo.png'
      await logo.decode().catch(() => null)

      if (!cancelled && logo.complete && logo.naturalWidth > 0) {
        const x = (canvas.width - QR_LOGO_SIZE) / 2
        const y = (canvas.height - QR_LOGO_SIZE) / 2

        context.fillStyle = '#ffffff'
        context.beginPath()
        context.roundRect(
          x - QR_LOGO_PADDING,
          y - QR_LOGO_PADDING,
          QR_LOGO_SIZE + QR_LOGO_PADDING * 2,
          QR_LOGO_SIZE + QR_LOGO_PADDING * 2,
          QR_LOGO_RADIUS
        )
        context.fill()
        context.drawImage(logo, x, y, QR_LOGO_SIZE, QR_LOGO_SIZE)
      }

      if (!cancelled) {
        exportCanvasRef.current = canvas
        setPreviewUrl(canvas.toDataURL('image/png'))
        setRendering(false)
      }
    }

    void renderQr()

    return () => {
      cancelled = true
    }
  }, [background, link.url])

  const download = () => {
    const canvas = exportCanvasRef.current
    if (!canvas) return

    const anchor = document.createElement('a')
    anchor.download = `${link.definition.slug}-${background}.png`
    anchor.href = canvas.toDataURL('image/png')
    anchor.click()
  }

  return (
    <Card className="border-white/10 bg-white/[0.03]">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-white">
          <QrCodeIcon data-icon="inline-start" />
          QR Code
        </CardTitle>
        <CardDescription>Generated for {link.url} at {QR_EXPORT_SIZE}px.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex gap-2">
          <Button
            type="button"
            variant={background === 'white' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setBackground('white')}
          >
            White
          </Button>
          <Button
            type="button"
            variant={background === 'transparent' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setBackground('transparent')}
          >
            Transparent
          </Button>
        </div>

        <div className="relative flex justify-center rounded-2xl border border-white/10 bg-[linear-gradient(45deg,rgba(255,255,255,0.06)_25%,transparent_25%),linear-gradient(-45deg,rgba(255,255,255,0.06)_25%,transparent_25%),linear-gradient(45deg,transparent_75%,rgba(255,255,255,0.06)_75%),linear-gradient(-45deg,transparent_75%,rgba(255,255,255,0.06)_75%)] bg-[length:18px_18px] bg-[position:0_0,0_9px,9px_-9px,-9px_0px] p-4">
          <div
            className="relative aspect-square w-full overflow-hidden rounded-xl"
            style={{ maxWidth: QR_PREVIEW_SIZE }}
          >
            {rendering && <Skeleton className="absolute inset-0 rounded-xl" />}
            {previewUrl && (
              <NextImage
                src={previewUrl}
                alt={`QR code preview for ${link.url}`}
                fill
                unoptimized
                className="rounded-xl object-contain"
              />
            )}
          </div>
        </div>

        <Button type="button" onClick={download} disabled={rendering}>
          {rendering ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
          Download PNG
        </Button>
      </CardContent>
    </Card>
  )
}
