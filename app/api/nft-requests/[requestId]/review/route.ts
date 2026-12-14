import { NextResponse } from "next/server"
import { NftRequestAdminError, requireNftRequestAdmin } from "@/lib/server/nftRequestAdmin"
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin"
import { createSupabaseServerClient } from "@/lib/supabase/server"

type RouteContext = {
  params: Promise<{
    requestId: string
  }>
}

type ReviewPayload = {
  status?: string
  reviewNote?: string | null
  consentReceiptId?: string | null
}

const REVIEWABLE_STATUSES = new Set(["approved", "rejected"])

export async function POST(request: Request, context: RouteContext) {
  try {
    const { requestId } = await context.params
    const payload = (await request.json()) as ReviewPayload
    const status = typeof payload.status === "string" ? payload.status.trim() : ""
    const reviewNote = typeof payload.reviewNote === "string" ? payload.reviewNote.trim() : null
    const { consentReceiptId } = payload

    if (!REVIEWABLE_STATUSES.has(status) || (consentReceiptId != null && typeof consentReceiptId !== "string")) {
      return NextResponse.json({ error: "Invalid review request." }, { status: 400 })
    }
    if (status === "approved" && !consentReceiptId) {
      return NextResponse.json({ error: "Approval requires a request with recorded publication consent." }, { status: 400 })
    }

    const supabase = await createSupabaseServerClient()
    const { user } = await requireNftRequestAdmin(supabase, request)
    const dataClient = getSupabaseAdminClient() ?? supabase

    let pendingRequest = dataClient
      .from("nft_requests")
      .update({
        status,
        review_note: reviewNote || null,
        reviewed_at: new Date().toISOString(),
        reviewed_by: user?.id ?? null,
      })
      .eq("id", requestId)
      .eq("status", "pending")
      .neq("asset_state", "burned")

    if (typeof consentReceiptId === "string") {
      pendingRequest = pendingRequest.eq("consent_receipt_id", consentReceiptId)
    } else if (consentReceiptId === null) {
      pendingRequest = pendingRequest.is("consent_receipt_id", null)
    }
    const { data, error } = await pendingRequest
      .select("*")
      .maybeSingle()

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    if (!data) {
      return NextResponse.json({ error: "This request changed after you opened it. Refresh the queue and review it again." }, { status: 409 })
    }

    return NextResponse.json(data)
  } catch (error) {
    if (error instanceof NftRequestAdminError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    const message = error instanceof Error ? error.message : "Could not update the NFT request."
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
