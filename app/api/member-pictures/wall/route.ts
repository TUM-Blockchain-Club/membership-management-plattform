import { after } from 'next/server'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { PictureWallAccessError, requirePictureWallAccess } from '@/lib/server/picture-wall/access'
import { claimPictureWallJob, runPictureWallJob, type PictureWallAdmin } from '@/lib/server/picture-wall/job'

// The image edit takes about a minute; the work continues after the response (see `after` below).
export const maxDuration = 300

/**
 * Put the shared wall behind a member's current picture, in the background.
 * Body: { memberId }. The caller must be that member or a board member. The server reads the picture
 * itself and only replaces it if it is unchanged when the work finishes, so the client sends no URL.
 */
export async function POST(request: Request) {
  try {
    const payload = (await request.json().catch(() => null)) as { memberId?: unknown } | null
    const memberId = Number(payload?.memberId)
    if (!Number.isSafeInteger(memberId) || memberId <= 0) {
      return Response.json({ error: 'A member id is required.' }, { status: 400 })
    }
    await requirePictureWallAccess(memberId)

    const admin = getSupabaseAdminClient() as PictureWallAdmin | null
    if (!admin) return Response.json({ error: 'The picture service is not set up.' }, { status: 503 })

    const claim = await claimPictureWallJob(admin, memberId)
    if ('blocked' in claim) {
      const limited = claim.blocked === 'member-limit' || claim.blocked === 'daily-limit'
      return Response.json({ status: 'skipped', reason: claim.blocked }, { status: limited ? 429 : 200 })
    }

    after(async () => {
      try {
        await runPictureWallJob(admin, claim.jobId, memberId)
      } catch (error) {
        console.error('[picture-wall] job crashed', {
          jobId: claim.jobId,
          message: error instanceof Error ? error.message : 'unknown',
        })
      }
    })
    return Response.json({ status: 'queued' }, { status: 202 })
  } catch (error) {
    if (error instanceof PictureWallAccessError)
      return Response.json({ error: error.message }, { status: error.status })
    console.error('[picture-wall] request failed', error instanceof Error ? error.message : 'unknown')
    return Response.json({ error: 'The picture could not be queued.' }, { status: 503 })
  }
}
