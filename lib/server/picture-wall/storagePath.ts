import 'server-only'

/** Where a member's picture lives in the public `member-pictures` bucket, and how new files are named. */

export const MEMBER_PICTURES_BUCKET = 'member-pictures'

/**
 * The object name behind a stored picture URL, or null when the URL is not one of ours.
 * Only plain file names are accepted (no folders, no dot segments): the result is fed to Storage.
 */
export function memberPictureObjectName(
  url: string | null | undefined,
  supabaseUrl: string | null | undefined,
): string | null {
  if (!url || !supabaseUrl) return null
  const prefix = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/public/${MEMBER_PICTURES_BUCKET}/`
  const trimmed = url.trim()
  if (!trimmed.startsWith(prefix)) return null
  const rest = trimmed.slice(prefix.length).split(/[?#]/)[0]
  let name: string
  try {
    name = decodeURIComponent(rest)
  } catch {
    return null
  }
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(name) && !name.includes('..') ? name : null
}

/** A fresh name for the processed picture. The member's own upload is never overwritten. */
export function wallPictureObjectName(memberId: number, now: number = Date.now()): string {
  return `${memberId}-wall-${now}.jpg`
}
