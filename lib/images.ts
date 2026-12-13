/**
 * Resizes public Supabase Storage images through the Next.js image optimizer.
 *
 * Member photos are stored at up to 800px (older uploads are larger) but shown
 * at 24-150px. Serving them through `/_next/image` returns a WebP at the
 * displayed size, which cut /members from ~13 MB of photos to a few hundred KB.
 * The host is allowlisted in `next.config.ts` (`images.remotePatterns`); other
 * URLs (blob:, data:, signed or third-party URLs) are returned unchanged.
 */

/** Widths the optimizer accepts: Next.js' default `imageSizes` plus the smallest `deviceSizes`. */
const OPTIMIZER_WIDTHS = [32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080] as const
const QUALITY = 75

const supabaseOrigin = (() => {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).origin : null
  } catch {
    return null
  }
})()

const PUBLIC_STORAGE_PATH = '/storage/v1/object/public/'

export function isOptimizableImageUrl(src: string | null | undefined): src is string {
  return Boolean(src && supabaseOrigin && src.startsWith(`${supabaseOrigin}${PUBLIC_STORAGE_PATH}`))
}

function optimizerUrl(src: string, width: number) {
  return `/_next/image?url=${encodeURIComponent(src)}&w=${width}&q=${QUALITY}`
}

function nearestWidth(target: number) {
  return OPTIMIZER_WIDTHS.find((width) => width >= target) ?? OPTIMIZER_WIDTHS[OPTIMIZER_WIDTHS.length - 1]
}

/**
 * `src`/`srcSet`/`sizes` for an image displayed `displayWidth` CSS pixels wide.
 * The 1x and 2x candidates keep photos sharp on retina screens.
 */
export function getResponsiveImageProps(src: string, displayWidth: number) {
  if (!isOptimizableImageUrl(src)) return { src }

  const oneX = nearestWidth(displayWidth)
  const twoX = nearestWidth(displayWidth * 2)
  return {
    src: optimizerUrl(src, twoX),
    srcSet: oneX === twoX ? undefined : `${optimizerUrl(src, oneX)} ${oneX}w, ${optimizerUrl(src, twoX)} ${twoX}w`,
    sizes: `${displayWidth}px`,
  }
}
