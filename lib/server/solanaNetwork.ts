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

export const isMainnetNftOperatorConfigured = () =>
  !process.env.VERCEL && Boolean(process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH?.trim())

export const canWriteMembershipNfts = (request: Request, signedIn: boolean) => {
  if (getConfiguredSolanaNetwork() === 'devnet') return true
  const url = new URL(request.url)
  const origin = request.headers.get('origin')
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  return signedIn && isMainnetNftOperatorConfigured() && loopback
    && (origin === null || origin === url.origin)
}

export const assertNftChainWriteAccess = (request: Request, signedIn: boolean) => {
  if (!canWriteMembershipNfts(request, signedIn)) {
    throw new NftChainWriteAccessError('Mainnet chain actions require a signed-in NFT administrator on the IT workstation.')
  }
}

// An asset can only be changed with the signer, RPC and collection of its own network.
export const assertAssetOnConfiguredNetwork = (assetNetwork: string | null | undefined) => {
  const configured = getConfiguredSolanaNetwork()
  if (assetNetwork !== configured) {
    throw new SolanaNetworkMismatchError(
      `This membership NFT is on Solana ${assetNetwork || 'an unknown network'}, but the platform is configured for ${configured}. ` +
        `Chain actions on it are refused; re-issue the membership on ${configured} instead.`
    )
  }
}
