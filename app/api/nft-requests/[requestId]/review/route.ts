import { NextResponse } from 'next/server'
import { NftRequestAdminError, requireNftRequestAdmin } from '@/lib/server/nftRequestAdmin'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

type RouteContext = {
  params: Promise<{
    requestId: string
  }>
}

type ReviewPayload = {
  reviewNote?: string | null
  consentReceiptId?: string | null
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const { requestId } = await context.params
    const payload = (await request.json().catch(() => null)) as (ReviewPayload & { status?: unknown }) | null
    const reviewNote = typeof payload?.reviewNote === 'string' ? payload.reviewNote.trim() : ''
    const consentReceiptId = payload?.consentReceiptId

    if (
      !reviewNote ||
      (payload?.status !== undefined && payload.status !== 'rejected') ||
      (consentReceiptId !== null && typeof consentReceiptId !== 'string')
    ) {
      return NextResponse.json({ error: 'A rejection requires a note and the reviewed submission.' }, { status: 400 })
    }

    const supabase = await createSupabaseServerClient()
    const { user } = await requireNftRequestAdmin(supabase, request)
    const dataClient = getSupabaseAdminClient() ?? supabase

    const pendingRequest = dataClient
      .from('nft_requests')
      .update({
        status: 'rejected',
        review_note: reviewNote,
        reviewed_at: new Date().toISOString(),
        reviewed_by: user?.id ?? null,
      })
      .eq('id', requestId)
      .eq('status', 'pending')
      .neq('asset_state', 'burned')

    const reviewedRequest =
      consentReceiptId === null
        ? pendingRequest.is('consent_receipt_id', null)
        : pendingRequest.eq('consent_receipt_id', consentReceiptId)
    const { data, error } = await reviewedRequest.select('*').maybeSingle()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: error.code === '55P03' ? 409 : 500 })
    }
    if (!data) {
      return NextResponse.json(
        { error: 'This request changed after you opened it. Refresh the queue and review it again.' },
        { status: 409 },
      )
    }

    return NextResponse.json(data)
  } catch (error) {
    if (error instanceof NftRequestAdminError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    const message = error instanceof Error ? error.message : 'Could not update the NFT request.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
