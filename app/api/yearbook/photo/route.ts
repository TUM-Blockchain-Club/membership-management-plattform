import { isYearbookPhotoPath } from '@/lib/yearbook'
import {
  canViewerAccessYearbookPhoto,
  downloadYearbookPhotoForWeb,
  requireYearbookViewer,
  yearbookErrorResponse,
} from '@/lib/server/yearbook'

/**
 * Serves a private yearbook photo to an authorized member with immutable private
 * browser caching so repeated page loads do not re-download from Supabase Storage.
 * Query params:
 *   - path: storage object path (<editionId>/<memberId>/<portrait|entry>-<uuid>.jpg)
 *   - variant: 'preview' (default, lightweight JPEG) | 'full' (original print JPEG)
 */
export async function GET(request: Request) {
  try {
    const viewer = await requireYearbookViewer()
    const { searchParams } = new URL(request.url)
    const path = searchParams.get('path') ?? ''
    const variant = searchParams.get('variant') === 'full' ? 'full' : 'preview'

    if (!isYearbookPhotoPath(path)) {
      return new Response('Photo not found.', { status: 404 })
    }

    const allowed = await canViewerAccessYearbookPhoto(viewer, path)
    if (!allowed) {
      return new Response('Forbidden.', { status: 403 })
    }

    const bytes = await downloadYearbookPhotoForWeb(viewer.admin, path, variant)
    if (!bytes) {
      return new Response('Photo not found.', { status: 404 })
    }

    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'private, max-age=31536000, immutable',
        Vary: 'Cookie',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return yearbookErrorResponse(error, 'Could not load yearbook photo.')
  }
}
