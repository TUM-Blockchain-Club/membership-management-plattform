"use client"

import * as React from "react"
import { Avatar as AvatarPrimitive } from "radix-ui"

import { getResponsiveImageProps } from "@/lib/images"
import { cn } from "@/lib/utils"

function Avatar({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Root> & {
  size?: "default" | "sm" | "lg"
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      className={cn(
        "group/avatar relative flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-full after:border after:border-border after:mix-blend-darken data-[size=lg]:size-10 data-[size=sm]:size-6 dark:after:mix-blend-lighten",
        className
      )}
      {...props}
    />
  )
}

function AvatarImage({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Image>) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn(
        "aspect-square size-full rounded-full object-cover",
        className
      )}
      {...props}
    />
  )
}

/**
 * A member photo that loads natively and lazily. Radix's AvatarImage preloads
 * every source with `new Image()` (ignoring `loading="lazy"`), which made
 * /members download every photo at full size on open. This renders a real
 * <img> over AvatarFallback, sized for `displaySize` CSS pixels through the
 * image optimizer, and fades in once decoded instead of popping in.
 */
function AvatarLazyImage({
  src,
  displaySize,
  className,
  alt = "",
  loading = "lazy",
  onLoad,
  onError,
  ...props
}: Omit<React.ComponentProps<"img">, "src" | "srcSet" | "sizes"> & {
  src: string | null | undefined
  /** Rendered width in CSS pixels; picks the 1x/2x optimizer widths. */
  displaySize: number
}) {
  const [result, setResult] = React.useState<{ src: string; status: "loaded" | "error" } | null>(null)
  const status = src && result?.src === src ? result.status : "loading"

  // A cached image can finish before hydration attaches onLoad.
  const imageRef = React.useCallback((node: HTMLImageElement | null) => {
    if (src && node?.complete && node.naturalWidth > 0) {
      setResult((current) => (current?.src === src ? current : { src, status: "loaded" }))
    }
  }, [src])

  if (!src || status === "error") return null

  return (
    // eslint-disable-next-line @next/next/no-img-element -- lazy, optimizer-sized avatar layered over the fallback
    <img
      ref={imageRef}
      data-slot="avatar-image"
      {...getResponsiveImageProps(src, displaySize)}
      alt={alt}
      loading={loading}
      decoding="async"
      onLoad={(event) => {
        setResult({ src, status: "loaded" })
        onLoad?.(event)
      }}
      onError={(event) => {
        setResult({ src, status: "error" })
        onError?.(event)
      }}
      className={cn(
        "absolute inset-0 size-full rounded-full object-cover transition-opacity duration-200 ease-out motion-reduce:transition-none",
        status === "loaded" ? "opacity-100" : "opacity-0",
        className
      )}
      {...props}
    />
  )
}

function AvatarFallback({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback>) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-muted text-sm text-muted-foreground group-data-[size=sm]/avatar:text-xs",
        className
      )}
      {...props}
    />
  )
}

function AvatarBadge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="avatar-badge"
      className={cn(
        "absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-primary text-primary-foreground bg-blend-color ring-2 ring-background select-none",
        "group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden",
        "group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2",
        "group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2",
        className
      )}
      {...props}
    />
  )
}

function AvatarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group"
      className={cn(
        "group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
        className
      )}
      {...props}
    />
  )
}

function AvatarGroupCount({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        "relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm text-muted-foreground ring-2 ring-background group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3",
        className
      )}
      {...props}
    />
  )
}

export {
  Avatar,
  AvatarImage,
  AvatarLazyImage,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  AvatarBadge,
}
