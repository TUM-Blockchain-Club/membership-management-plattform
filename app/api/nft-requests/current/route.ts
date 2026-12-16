import { acceptsCurrentNftLegal, NFT_LEGAL_DOCUMENTS } from '@/lib/nftLegal'
import { hasCurrentNftConsent } from '@/lib/server/nftPublicationConsent'
import { NextResponse } from "next/server"
import { NFT_REQUEST_IMAGE_BUCKET } from "@/lib/nftRequestConstants"
import { isSolanaPublicKey } from "@/lib/solanaAddress"
import { getSavedMintDestination } from "@/lib/nftLifecycle"
import {
  NftRequestCurrentMemberError,
  resolveCurrentNftRequestMember,
} from "@/lib/server/nftRequestCurrentMember"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import { getConfiguredSolanaNetwork } from "@/lib/server/solanaNetwork"

type SavePayload = {
  publication_consent?: unknown
  legal_version?: unknown
  display_name?: string
  fun_facts?: string | null
  image_path?: string
  image_url?: string
  mint_destination?: 'club' | 'member'
  requested_wallet_address?: string | null
}

const REQUEST_COLUMNS = '*'

export async function GET(request: Request) {
  try {
    const supabase = await createSupabaseServerClient()
    const { member, dataClient } = await resolveCurrentNftRequestMember(supabase, request)

    const { data, error } = await dataClient
      .from("nft_requests")
      .select(REQUEST_COLUMNS)
      .eq("member_id", member.ID)
      .maybeSingle()

    if (error) {
      return NextResponse.json(
        { error: error.message || "Could not load the current NFT request." },
        { status: 500 }
      )
    }

    return NextResponse.json({
      network: getConfiguredSolanaNetwork(),
      memberId: member.ID,
      member: {
        id: member.ID,
        name: member.Name,
        batch: member.Batch,
        email: member["TBC Email"],
        department: member.Department,
      },
      request: data ? { ...data, consent_required: !await hasCurrentNftConsent(dataClient, data) } : null,
    })
  } catch (error) {
    if (error instanceof NftRequestCurrentMemberError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    const message = error instanceof Error ? error.message : "Could not load the current NFT request."
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as SavePayload
    const supabase = await createSupabaseServerClient()
    const { user, member, dataClient } = await resolveCurrentNftRequestMember(supabase, request)
    if (!user) return NextResponse.json({ error: 'Sign in to record publication consent.' }, { status: 401 })
    if (!payload || !acceptsCurrentNftLegal(payload)) return NextResponse.json({ error: 'Accept the current NFT publication consent and terms.' }, { status: 400 })

    const displayName = payload.display_name?.trim()
    const funFacts = payload.fun_facts?.trim() || null
    const imagePath = payload.image_path?.trim()
    const imageUrl = payload.image_url?.trim()
    const { data: previousRequest } = await dataClient
      .from("nft_requests")
      .select("image_path, request_image_bucket, approved_image_path, asset_address, mint_destination, requested_wallet_address")
      .eq("member_id", member.ID)
      .maybeSingle()
    const { mintDestination, requestedWalletAddress } = getSavedMintDestination(payload, previousRequest)

    if (!displayName) {
      return NextResponse.json({ error: "Display name is required." }, { status: 400 })
    }

    if (!imagePath || !imageUrl) {
      return NextResponse.json({ error: "Image upload is required." }, { status: 400 })
    }

    if (mintDestination !== 'club' && mintDestination !== 'member') {
      return NextResponse.json({ error: "Choose a valid mint destination." }, { status: 400 })
    }

    if (mintDestination === 'member' && (!requestedWalletAddress || !isSolanaPublicKey(requestedWalletAddress))) {
      return NextResponse.json({ error: "Enter a valid Solana wallet address." }, { status: 400 })
    }

    const expectedImagePrefix = `${member.ID}/`
    if (!imagePath.startsWith(expectedImagePrefix)) {
      return NextResponse.json(
        { error: "Uploaded image path does not belong to the current user." },
        { status: 403 }
      )
    }

    if (funFacts && funFacts.length > 50) {
      return NextResponse.json({ error: "Fun facts must be 50 characters or fewer." }, { status: 400 })
    }

    const { data, error } = await dataClient.rpc('save_nft_request_with_consent', {
      p_member_id: member.ID,
      p_actor_id: user.id,
      p_payload: { display_name: displayName, fun_facts: funFacts, image_path: imagePath,
        image_url: imageUrl, mint_destination: mintDestination,
        requested_wallet_address: requestedWalletAddress,
        publication_consent: true, legal_version: NFT_LEGAL_DOCUMENTS.version },
      p_documents: NFT_LEGAL_DOCUMENTS,
    })

    if (error || !data) {
      return NextResponse.json(
        { error: error?.message || "Could not save the NFT request." },
        { status: error?.code === '55P03' ? 409 : 500 }
      )
    }

    if (
      previousRequest?.image_path &&
      previousRequest.image_path !== imagePath &&
      previousRequest.image_path !== previousRequest.approved_image_path
    ) {
      await dataClient.storage
        .from(previousRequest.request_image_bucket || NFT_REQUEST_IMAGE_BUCKET)
        .remove([previousRequest.image_path])
    }

    return NextResponse.json({
      network: getConfiguredSolanaNetwork(),
      memberId: member.ID,
      request: { ...data, consent_required: false },
    })
  } catch (error) {
    if (error instanceof NftRequestCurrentMemberError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    const message = error instanceof Error ? error.message : "Could not save the NFT request."
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  try {
    const supabase = await createSupabaseServerClient()
    const { member, dataClient } = await resolveCurrentNftRequestMember(supabase, request)

    const { data: currentRequest, error: lookupError } = await dataClient
      .from("nft_requests")
      .select(REQUEST_COLUMNS)
      .eq("member_id", member.ID)
      .maybeSingle()

    if (lookupError) {
      return NextResponse.json(
        { error: lookupError.message || "Could not load the current NFT request." },
        { status: 500 }
      )
    }

    if (!currentRequest) {
      return NextResponse.json({ error: "No NFT request exists for the current user." }, { status: 404 })
    }

    if (currentRequest.asset_address || currentRequest.mint_tx_hash) {
      return NextResponse.json(
        { error: "Minted NFT requests must be removed through the board lifecycle action." },
        { status: 409 }
      )
    }

    const { error: deleteError } = await dataClient
      .from("nft_requests")
      .delete()
      .eq("member_id", member.ID)

    if (deleteError) {
      return NextResponse.json(
        { error: deleteError.message || "Could not delete the NFT request." },
        { status: deleteError.code === '55P03' ? 409 : 500 }
      )
    }

    let storageWarning: string | null = null
    const imagePath = typeof currentRequest.image_path === "string" ? currentRequest.image_path.trim() : ""

    if (imagePath) {
      const { error: storageError } = await dataClient.storage
        .from(NFT_REQUEST_IMAGE_BUCKET)
        .remove([imagePath])

      if (storageError) {
        storageWarning =
          storageError.message || "The request was deleted, but the uploaded image could not be removed."
      }
    }

    return NextResponse.json({ storageWarning })
  } catch (error) {
    if (error instanceof NftRequestCurrentMemberError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    const message = error instanceof Error ? error.message : "Could not delete the NFT request."
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
