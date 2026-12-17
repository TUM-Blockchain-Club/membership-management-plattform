'use client'

import Image from 'next/image'
import { useRef, useState, type PointerEvent, type KeyboardEvent } from 'react'
import { ArrowUpRight, RotateCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import styles from './NftPreview.module.css'

/**
 * Presentation only: the preview never claims minting, approval or ownership.
 * The card tilts toward the pointer only while hovered, and is otherwise still:
 * no page-wide pointer tracking and no idle animation.
 */
export function NftPreview({
  imageUrl,
  displayName,
  onImageError,
  compact = false,
  draft = false,
  loading,
}: {
  imageUrl?: string | null
  displayName?: string | null
  onImageError?: () => void
  draft?: boolean
  compact?: boolean
  loading?: 'eager' | 'lazy'
}) {
  const root = useRef<HTMLDivElement>(null)
  const [flipped, setFlipped] = useState(false)

  const reset = () => {
    const element = root.current
    if (!element) return
    for (const property of ['--tilt-x', '--tilt-y', '--light-x', '--light-y']) element.style.removeProperty(property)
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === 'touch' || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const x = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    const y = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height))
    const style = root.current?.style
    style?.setProperty('--tilt-x', `${(0.5 - y) * 16}deg`)
    style?.setProperty('--tilt-y', `${(x - 0.5) * 22}deg`)
    style?.setProperty('--light-x', `${x * 100}%`)
    style?.setProperty('--light-y', `${y * 100}%`)
  }
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape') {
      setFlipped(false)
      reset()
    }
  }

  return (
    <div ref={root} className={cn(styles.root, compact && styles.compact)}>
      <div className={styles.stage}>
        <div className={styles.aura} aria-hidden="true" />
        <div className={styles.float}>
          <button
            type="button"
            className={styles.object}
            onPointerMove={move}
            onPointerLeave={reset}
            onPointerCancel={reset}
            onBlur={reset}
            onKeyDown={keyDown}
            onClick={() => setFlipped((value) => !value)}
            aria-label={flipped ? 'Show NFT artwork' : 'Turn NFT card to see details'}
            aria-pressed={flipped}
          >
            <span className={styles.turn} data-flipped={flipped}>
              <span className={cn(styles.face, styles.front)} aria-hidden={flipped}>
                {imageUrl ? (
                  <Image
                    src={imageUrl}
                    alt={`${draft ? 'Draft' : 'Minted'} membership NFT for ${displayName || 'member'}`}
                    fill
                    unoptimized
                    loading={loading}
                    sizes={compact ? '200px' : '340px'}
                    className={styles.artwork}
                    onError={onImageError}
                  />
                ) : (
                  <>
                    <span className={styles.header}>
                      <span>
                        TUM
                        <br />
                        BLOCKCHAIN CLUB
                      </span>
                      <span className={styles.edition}>
                        MEMBER
                        <br />
                        EDITION
                      </span>
                    </span>
                    <span className={styles.sculpture} aria-hidden="true">
                      <span className={styles.orbit} />
                      <span className={styles.orbitTwo} />
                      <span className={styles.symbolShadow} />
                      <span className={styles.symbol} />
                      <span className={styles.spark} />
                    </span>
                    <span className={styles.vertical}>CONNECTED BY CURIOSITY</span>
                    <span className={styles.title}>
                      Member
                      <br />
                      <span>Pass.</span>
                    </span>
                    <span className={styles.footer}>
                      <span className={styles.chainDot} />
                      Solana<span className={styles.previewLabel}>COLLECTIBLE PREVIEW</span>
                    </span>
                  </>
                )}
                <span className={styles.foil} aria-hidden="true" />
                <span className={styles.rim} aria-hidden="true" />
              </span>
              <span className={cn(styles.face, styles.back)} aria-hidden={!flipped}>
                <span className={styles.header}>
                  <span>
                    TUM
                    <br />
                    BLOCKCHAIN CLUB
                  </span>
                  <RotateCw size={18} />
                </span>
                <span className={styles.backContent}>
                  <span className={styles.backSymbol} aria-hidden="true" />
                  <span className={styles.backTitle}>{imageUrl ? 'One of us.' : 'Make it yours.'}</span>
                  <span className={styles.backCopy}>
                    {imageUrl
                      ? 'Your club membership, as a digital collectible.'
                      : 'Your portrait. Your story. Your place in the club.'}
                  </span>
                  <span className={styles.backNote}>
                    {draft
                      ? 'Draft preview. Nothing has been submitted or published.'
                      : imageUrl
                        ? 'View your NFT status for ownership and on-chain details.'
                        : 'Personalized artwork is created after your request is reviewed and minted.'}
                  </span>
                </span>
                <span className={styles.footer}>
                  TBC MEMBERSHIP
                  <ArrowUpRight size={16} />
                </span>
                <span className={styles.rim} aria-hidden="true" />
              </span>
            </span>
          </button>
        </div>
      </div>
      <div className={styles.controls}>
        <button type="button" className={styles.hint} onClick={() => setFlipped((value) => !value)}>
          <RotateCw size={12} aria-hidden="true" />
          {flipped ? 'Back to artwork' : 'Tap to turn'}
        </button>
      </div>
    </div>
  )
}
