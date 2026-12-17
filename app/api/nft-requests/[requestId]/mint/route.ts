import { NftPublicationConsentError } from '@/lib/server/nftPublicationConsent'
import { NextResponse } from 'next/server'
import { getMembershipAssetState, getRequestedMintOwnerAddress } from '@/lib/nftLifecycle'
import { isSolanaPublicKey } from '@/lib/solanaAddress'
import { confirmNftChainOperation, failNftChainOperation, startNftPublication } from '@/lib/server/nftChainOperation'
import { NftRequestAdminError, requireNftRequestAdmin } from '@/lib/server/nftRequestAdmin'
import {
  loadMembershipNftRecord,
  deleteSupersededMembershipPublicAssets,
  deleteSupersededMembershipSourceImages,
  renderAndUploadMembershipAssets,
} from '@/lib/server/membershipNftAssets'
import { mintMembershipAsset, updateMembershipAsset } from '@/lib/server/solanaMembership'
import {
  assertAssetOnConfiguredNetwork,
  canPublishMembershipNfts,
  NftChainWriteAccessError,
  SolanaNetworkMismatchError,
} from '@/lib/server/solanaNetwork'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { createSupabaseServerClient } from '@/lib/supabase/server'

type RouteContext = { params: Promise<{ requestId: string }> }

export async function POST(request: Request, context: RouteContext) {
  let operationId: string | null = null
  let confirmedOnChain = false

  try {
    const { requestId } = await context.params
    const supabase = await createSupabaseServerClient()
    const { user } = await requireNftRequestAdmin(supabase, request)
    const dataClient = getSupabaseAdminClient() ?? supabase
    const record = await loadMembershipNftRecord(dataClient, requestId)
    const desiredState = getMembershipAssetState(record.member.status)

    if (desiredState === 'revoked') {
      return NextResponse.json(
        { error: 'Left, kicked or revoked members cannot receive a membership NFT.' },
        { status: 409 },
      )
    }
    if (record.request.asset_state === 'burned') {
      return NextResponse.json({ error: 'This membership NFT has been burned.' }, { status: 409 })
    }
    if (record.request.asset_address) assertAssetOnConfiguredNetwork(record.request.chain_network)
    if (!canPublishMembershipNfts(request, Boolean(user))) {
      throw new NftChainWriteAccessError('NFT publication requires a signed-in approver and a configured signer.')
    }
    const payload = (await request.json().catch(() => null)) as { consentReceiptId?: unknown } | null
    if (!record.request.consent_receipt_id) throw new NftPublicationConsentError()
    if (
      payload?.consentReceiptId !== record.request.consent_receipt_id ||
      !['pending', 'approved'].includes(record.request.status)
    ) {
      return NextResponse.json(
        { error: 'This request changed after you opened it. Refresh the queue and review it again.' },
        { status: 409 },
      )
    }

    const requestedOwnerAddress = record.request.asset_address
      ? null
      : getRequestedMintOwnerAddress(record.request.mint_destination, record.request.requested_wallet_address)
    if (requestedOwnerAddress && !isSolanaPublicKey(requestedOwnerAddress)) {
      return NextResponse.json({ error: 'The requested Solana wallet address is invalid.' }, { status: 409 })
    }

    const assetState = desiredState === 'alumni' ? 'alumni' : 'active'
    const operation = record.request.asset_address ? 'update' : 'mint'
    operationId = await startNftPublication(
      dataClient,
      requestId,
      record.request.consent_receipt_id,
      record.request.metadata_version,
    )
    if (!operationId) {
      return NextResponse.json(
        { error: 'This submission is already publishing, was already published, or has changed. Refresh the queue.' },
        { status: 409 },
      )
    }
    const rendered = await renderAndUploadMembershipAssets(dataClient, record, assetState)
    const chainResult = record.request.asset_address
      ? await updateMembershipAsset({
          assetAddress: record.request.asset_address,
          network: record.request.chain_network,
          name: `${record.request.display_name} — TBC Membership`,
          uri: rendered.metadataUrl,
        })
      : await mintMembershipAsset({
          name: `${record.request.display_name} — TBC Membership`,
          ownerAddress: requestedOwnerAddress,
          uri: rendered.metadataUrl,
        })

    const mintedAssetAddress =
      'assetAddress' in chainResult && typeof chainResult.assetAddress === 'string' ? chainResult.assetAddress : null
    const assetAddress = record.request.asset_address || mintedAssetAddress
    confirmedOnChain = true

    const now = new Date().toISOString()
    const { data: updatedRequest, error: updateError } = await dataClient
      .from('nft_requests')
      .update({
        status: 'approved',
        reviewed_at: record.request.status === 'pending' ? now : undefined,
        reviewed_by: record.request.status === 'pending' ? user?.id : undefined,
        review_note: null,
        rendered_image_path: rendered.imagePath,
        image_url: rendered.imageUrl,
        metadata_path: rendered.metadataPath,
        metadata_url: rendered.metadataUrl,
        metadata_version: rendered.metadataVersion,
        approved_display_name: record.request.display_name,
        approved_fun_facts: record.request.fun_facts,
        approved_image_path: record.request.image_path,
        approved_image_bucket: record.request.request_image_bucket,
        chain_network: chainResult.network,
        collection_address: 'collectionAddress' in chainResult ? chainResult.collectionAddress : undefined,
        asset_address: assetAddress,
        owner_address: 'ownerAddress' in chainResult ? chainResult.ownerAddress : undefined,
        custody_status: record.request.asset_address ? undefined : requestedOwnerAddress ? 'member' : 'club',
        asset_state: assetState,
        mint_tx_hash: record.request.asset_address ? undefined : chainResult.signature,
        update_tx_hash: record.request.asset_address ? chainResult.signature : undefined,
        minted_at: record.request.asset_address ? undefined : now,
        updated_on_chain_at: now,
        last_chain_error: null,
        reconciled_at: now,
      })
      .eq('id', requestId)
      .select('*')
      .single()

    if (updateError || !updatedRequest) {
      return NextResponse.json(
        {
          error: `Confirmed on Solana (${chainResult.signature}) but failed to save the request: ${updateError?.message || 'unknown database error'}`,
          assetAddress,
          transactionSignature: chainResult.signature,
        },
        { status: 500 },
      )
    }

    await confirmNftChainOperation(dataClient, operationId, {
      assetAddress: assetAddress ?? undefined,
      signature: chainResult.signature,
    })

    if (record.request.asset_address) {
      await Promise.all([
        deleteSupersededMembershipPublicAssets(dataClient, record, [rendered.imagePath, rendered.metadataPath]),
        deleteSupersededMembershipSourceImages(dataClient, record, {
          bucket: record.request.request_image_bucket,
          path: record.request.image_path,
        }),
      ])
    }

    return NextResponse.json({
      request: updatedRequest,
      assetAddress,
      transactionSignature: chainResult.signature,
      operation,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Solana membership operation failed.'
    if (operationId && !confirmedOnChain) {
      const dataClient = getSupabaseAdminClient()
      if (dataClient) await failNftChainOperation(dataClient, operationId, message)
    }
    if (
      error instanceof NftRequestAdminError ||
      error instanceof NftPublicationConsentError ||
      error instanceof SolanaNetworkMismatchError ||
      error instanceof NftChainWriteAccessError
    ) {
      return NextResponse.json({ error: message }, { status: error.status })
    }
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
