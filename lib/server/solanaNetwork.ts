import 'server-only'

import type { SolanaNetwork } from '@/lib/nftLifecycle'

export const getConfiguredSolanaNetwork = (): SolanaNetwork => {
  const value = process.env.SOLANA_NETWORK?.trim() || 'devnet'
  if (value !== 'devnet' && value !== 'mainnet-beta') {
    throw new Error('SOLANA_NETWORK must be devnet or mainnet-beta.')
  }
  return value
}

export class SolanaNetworkMismatchError extends Error {
  readonly status = 409
}

export class NftChainWriteAccessError extends Error {
  readonly status = 403
}

export const getMainnetNftVaultConfig = () => {
  const url = process.env.ACCESS_VAULT_SUPABASE_URL?.trim()
  const key = process.env.ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return null
  try {
    const vault = new URL(url)
    const membership = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '')
    if (vault.protocol !== 'https:' || vault.origin === membership.origin) return null
    return { url: vault.origin, key }
  } catch {
    return null
  }
}

// Call only after requireNftRequestAdmin authorizes the approver.
export const canPublishMembershipNfts = (request: Request, signedIn: boolean) => {
  if (!signedIn) return false
  const origin = request.headers.get('origin')
  if (origin !== null && origin !== new URL(request.url).origin) return false
  return getConfiguredSolanaNetwork() === 'devnet' || Boolean(getMainnetNftVaultConfig())
}

export const canWriteMembershipNfts = (request: Request, signedIn: boolean, isItBoardMember: boolean) =>
  isItBoardMember && canPublishMembershipNfts(request, signedIn)

export const assertNftChainWriteAccess = (request: Request, signedIn: boolean, isItBoardMember: boolean) => {
  if (!canWriteMembershipNfts(request, signedIn, isItBoardMember)) {
    throw new NftChainWriteAccessError(
      'NFT chain actions require a signed-in IT & Development board member and a configured signer.',
    )
  }
}

// An asset can only be changed with the signer, RPC and collection of its own network.
export const assertAssetOnConfiguredNetwork = (assetNetwork: string | null | undefined) => {
  const configured = getConfiguredSolanaNetwork()
  if (assetNetwork !== configured) {
    throw new SolanaNetworkMismatchError(
      `This membership NFT is on Solana ${assetNetwork || 'an unknown network'}, but the platform is configured for ${configured}. ` +
        `Chain actions on it are refused; re-issue the membership on ${configured} instead.`,
    )
  }
}
