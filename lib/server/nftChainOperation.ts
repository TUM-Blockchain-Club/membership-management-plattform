import 'server-only'

import { createSupabaseServerClient } from '@/lib/supabase/server'

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>
export type NftChainOperation = 'mint' | 'update' | 'claim' | 'burn' | 'reconcile'

export function startNftChainOperation(
  supabase: SupabaseServerClient,
  requestId: string,
  operation: Exclude<NftChainOperation, 'mint'>,
): Promise<string>
export function startNftChainOperation(
  supabase: SupabaseServerClient,
  requestId: string,
  operation: NftChainOperation,
): Promise<string | null>
export async function startNftChainOperation(
  supabase: SupabaseServerClient,
  requestId: string,
  operation: NftChainOperation,
) {
  const { data, error } = await supabase
    .from('nft_chain_operations')
    .insert({ request_id: requestId, operation, state: 'started' })
    .select('id')
    .single()
  if (operation === 'mint' && error?.code === '23505') return null
  if (error || !data) throw new Error(error?.message || 'Could not record the blockchain operation.')
  return data.id as string
}

export const confirmNftChainOperation = async (
  supabase: SupabaseServerClient,
  operationId: string,
  result: { assetAddress?: string; signature?: string }
) => {
  const { error } = await supabase
    .from('nft_chain_operations')
    .update({
      state: 'confirmed',
      asset_address: result.assetAddress ?? null,
      transaction_signature: result.signature ?? null,
      completed_at: new Date().toISOString(),
    })
    .eq('id', operationId)
  if (error) throw new Error(error.message)
}

export const failNftChainOperation = async (
  supabase: SupabaseServerClient,
  operationId: string,
  errorMessage: string
) => {
  await supabase
    .from('nft_chain_operations')
    .update({
      state: 'failed',
      error_message: errorMessage.slice(0, 2000),
      completed_at: new Date().toISOString(),
    })
    .eq('id', operationId)
}

export const startNftPublication = async (
  supabase: SupabaseServerClient,
  requestId: string,
  consentReceiptId: string,
  metadataVersion: number,
) => {
  const { data, error } = await supabase.rpc('start_nft_publication', {
    p_request_id: requestId,
    p_receipt_id: consentReceiptId,
    p_metadata_version: metadataVersion,
  })
  if (error?.code === '23505') return null
  if (error) throw new Error(error.message)
  return typeof data === 'string' ? data : null
}
