import 'server-only'
import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getPictureUrl } from '@/lib/memberUtils'
import { PictureWallInputError } from './imaging'
import { OpenAiSpendLimitError, createWallEditRequest, redactSecrets } from './openai'
import { PictureRejectedError, PictureSkippedError, renderWallPicture } from './pipeline'
import { MEMBER_PICTURES_BUCKET, memberPictureObjectName, wallPictureObjectName } from './storagePath'

// The job table is not part of the generated database types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- lib/types/database.types.ts does not model every table and RPC used here.
export type PictureWallAdmin = SupabaseClient<any, 'public', any>

/** Cost and abuse limits. One run costs about 3 cents; the OpenAI project also has its own spending cap. */
export const PICTURE_WALL_LIMITS = {
  perMemberPerDay: 3,
  globalPerDay: 60,
  /** After the account ran out of budget, do not call OpenAI again for this long. */
  spendLimitCooldownHours: 6,
  /** A job still "processing" after this long has crashed; it no longer blocks the member. */
  staleAfterMinutes: 10,
  maxSourceBytes: 15 * 1024 * 1024,
} as const

type ClaimResult = { jobId: string } | { blocked: 'disabled' | 'busy' | 'member-limit' | 'daily-limit' | 'cooldown' }

type PictureWallOutcome = {
  status: 'done' | 'skipped' | 'rejected' | 'failed'
  reason?: string
  resultUrl?: string
}

const isPictureWallConfigured = () =>
  Boolean(process.env.OPENAI_API_KEY) && process.env.PICTURE_WALL_ENABLED !== 'false'

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()

/** Reserve the right to process a member's picture: checks the limits and records a running job. */
export async function claimPictureWallJob(admin: PictureWallAdmin, memberId: number): Promise<ClaimResult> {
  if (!isPictureWallConfigured()) return { blocked: 'disabled' }

  const stale = new Date(Date.now() - PICTURE_WALL_LIMITS.staleAfterMinutes * 60_000).toISOString()
  await admin
    .from('member_picture_jobs')
    .update({ status: 'failed', reason: 'timed-out', finished_at: new Date().toISOString() })
    .eq('status', 'processing')
    .lt('created_at', stale)

  const cooling = await admin
    .from('member_picture_jobs')
    .select('id')
    .eq('reason', 'spend-limit')
    .gte('created_at', hoursAgo(PICTURE_WALL_LIMITS.spendLimitCooldownHours))
    .limit(1)
  if (cooling.error) throw new Error(`member_picture_jobs is not available: ${cooling.error.message}`)
  if (cooling.data?.length) return { blocked: 'cooldown' }

  const dayAgo = hoursAgo(24)
  const [mine, all] = await Promise.all([
    admin
      .from('member_picture_jobs')
      .select('id', { count: 'exact', head: true })
      .eq('member_id', memberId)
      .gte('created_at', dayAgo)
      .neq('status', 'skipped'),
    admin
      .from('member_picture_jobs')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', dayAgo)
      .neq('status', 'skipped'),
  ])
  if ((mine.count ?? 0) >= PICTURE_WALL_LIMITS.perMemberPerDay) return { blocked: 'member-limit' }
  if ((all.count ?? 0) >= PICTURE_WALL_LIMITS.globalPerDay) return { blocked: 'daily-limit' }

  const inserted = await admin
    .from('member_picture_jobs')
    .insert({ member_id: memberId, status: 'processing' })
    .select('id')
    .single()
  if (inserted.error) {
    if (inserted.error.code === '23505') return { blocked: 'busy' }
    throw new Error(`Could not record the picture job: ${inserted.error.message}`)
  }
  return { jobId: (inserted.data as { id: string }).id }
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const roundMetrics = (metrics: object) =>
  Object.fromEntries(
    Object.entries(metrics).map(([key, value]) => [key, Math.round((value as number) * 10_000) / 10_000]),
  )

/**
 * Process the member's current picture and, if it is still the same picture afterwards, replace it.
 * Never throws: every outcome is written to the job row and the member keeps a picture whatever happens.
 */
export async function runPictureWallJob(
  admin: PictureWallAdmin,
  jobId: string,
  memberId: number,
): Promise<PictureWallOutcome> {
  let spent = 0
  let sourceUrl: string | null = null
  let sourceSha: string | null = null

  const finish = async (
    outcome: PictureWallOutcome,
    extra: Record<string, unknown> = {},
  ): Promise<PictureWallOutcome> => {
    const { error } = await admin
      .from('member_picture_jobs')
      .update({
        status: outcome.status,
        reason: outcome.reason ?? null,
        source_url: sourceUrl,
        source_sha256: sourceSha,
        cost_usd: Math.round(spent * 10_000) / 10_000,
        finished_at: new Date().toISOString(),
        ...extra,
      })
      .eq('id', jobId)
    if (error) console.error('[picture-wall] could not write the job result', { jobId, message: error.message })
    console.info('[picture-wall]', { jobId, memberId, status: outcome.status, reason: outcome.reason, costUsd: spent })
    return outcome
  }

  try {
    const { data: row, error: readError } = await admin
      .from('members_main')
      .select('Picture')
      .eq('id', memberId)
      .maybeSingle()
    if (readError) throw new Error(`Could not read the member: ${readError.message}`)
    const rawPicture = (row as { Picture?: unknown } | null)?.Picture ?? null
    sourceUrl = getPictureUrl(rawPicture)
    const objectName = memberPictureObjectName(sourceUrl, process.env.NEXT_PUBLIC_SUPABASE_URL)
    if (!sourceUrl || !objectName || typeof rawPicture !== 'string')
      return await finish({ status: 'skipped', reason: 'no-stored-picture' })

    const download = await admin.storage.from(MEMBER_PICTURES_BUCKET).download(objectName)
    if (download.error || !download.data)
      throw new Error(`Could not download the picture: ${download.error?.message ?? 'empty'}`)
    const bytes = new Uint8Array(await download.data.arrayBuffer())
    if (bytes.length > PICTURE_WALL_LIMITS.maxSourceBytes)
      return await finish({ status: 'skipped', reason: 'file-too-large' })
    sourceSha = sha256(bytes)

    // The same bytes were already rejected: another run would cost money and fail the same checks.
    const repeat = await admin
      .from('member_picture_jobs')
      .select('id')
      .eq('member_id', memberId)
      .eq('source_sha256', sourceSha)
      .eq('status', 'rejected')
      .limit(1)
    if (repeat.data?.length) return await finish({ status: 'skipped', reason: 'already-rejected' })

    const edit = createWallEditRequest(process.env.OPENAI_API_KEY as string)
    const rendered = await renderWallPicture(bytes, async (png) => {
      const result = await edit(png)
      spent += result.costUsd
      return result
    })

    const resultName = wallPictureObjectName(memberId)
    const upload = await admin.storage.from(MEMBER_PICTURES_BUCKET).upload(resultName, rendered.jpeg, {
      contentType: 'image/jpeg',
      cacheControl: '1209600',
      upsert: false,
    })
    if (upload.error) throw new Error(`Could not upload the result: ${upload.error.message}`)
    const resultUrl = admin.storage.from(MEMBER_PICTURES_BUCKET).getPublicUrl(resultName).data.publicUrl

    // Replace the picture only if it is still the one we processed: the member may have uploaded another meanwhile.
    const swap = await admin
      .from('members_main')
      .update({ Picture: resultUrl })
      .eq('id', memberId)
      .eq('Picture', rawPicture)
      .select('id')
    if (swap.error) {
      await admin.storage.from(MEMBER_PICTURES_BUCKET).remove([resultName])
      throw new Error(`Could not save the new picture: ${swap.error.message}`)
    }
    if (!swap.data?.length) {
      await admin.storage.from(MEMBER_PICTURES_BUCKET).remove([resultName])
      return await finish({ status: 'skipped', reason: 'picture-changed' }, { metrics: roundMetrics(rendered.metrics) })
    }
    return await finish(
      { status: 'done', resultUrl },
      { result_url: resultUrl, result_sha256: sha256(rendered.jpeg), metrics: roundMetrics(rendered.metrics) },
    )
  } catch (error) {
    if (error instanceof PictureSkippedError) return finish({ status: 'skipped', reason: error.reason })
    if (error instanceof PictureRejectedError) {
      spent = Math.max(spent, error.costUsd)
      return finish(
        { status: 'rejected', reason: error.reason },
        error.metrics ? { metrics: roundMetrics(error.metrics) } : {},
      )
    }
    if (error instanceof PictureWallInputError) return finish({ status: 'skipped', reason: 'unreadable-image' })
    if (error instanceof OpenAiSpendLimitError) {
      console.error('[picture-wall] OpenAI spend limit reached; pausing runs')
      return finish({ status: 'failed', reason: 'spend-limit' })
    }
    const message = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)
    return finish({ status: 'failed', reason: message })
  }
}
