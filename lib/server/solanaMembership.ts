import 'server-only'

import { readFile } from 'node:fs/promises'
import {
  burnV1,
  create,
  fetchAssetV1,
  fetchCollectionV1,
  mplCore,
  transferV1,
  updateV2,
} from '@metaplex-foundation/mpl-core'
import {
  base58,
  createSignerFromKeypair,
  generateSigner,
  keypairIdentity,
  publicKey,
  type PublicKey,
} from '@metaplex-foundation/umi'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'
import type { SolanaNetwork } from '@/lib/nftLifecycle'
import { assertAssetOnConfiguredNetwork, getConfiguredSolanaNetwork, isMainnetNftOperatorConfigured } from '@/lib/server/solanaNetwork'

type AssetOnNetwork = { assetAddress: string; network: SolanaNetwork }
const requiredEnv = (key: string) => {
  const value = process.env[key]?.trim()
  if (!value) throw new Error(`Missing required Solana environment variable: ${key}`)
  return value
}

const parseSecretKey = (value: string) => {
  if (value.startsWith('[')) {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed) || parsed.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw new Error('SOLANA_WALLET_PRIVATE_KEY must be a Base58 key or a JSON byte array.')
    }
    const bytes = Uint8Array.from(parsed as number[])
    if (bytes.byteLength !== 64) throw new Error('SOLANA_WALLET_PRIVATE_KEY must contain 64 bytes.')
    return bytes
  }

  const bytes = base58.serialize(value)
  if (bytes.byteLength !== 64) throw new Error('SOLANA_WALLET_PRIVATE_KEY must contain 64 bytes.')
  return bytes
}

const GENESIS_HASHES: Record<SolanaNetwork, string> = {
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
}

let networkAssertion: Promise<void> | null = null

const assertConfiguredNetwork = async (rpcUrl: string, network: SolanaNetwork) => {
  if (networkAssertion) return networkAssertion
  networkAssertion = (async () => {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
    cache: 'no-store',
  })
  const payload = (await response.json()) as { result?: string; error?: { message?: string } }
  if (!response.ok || !payload.result) {
    throw new Error(payload.error?.message || 'Could not verify the configured Solana RPC network.')
  }
  if (payload.result !== GENESIS_HASHES[network]) {
    throw new Error(`SOLANA_NETWORK ${network} does not match the configured RPC.`)
  }
  })()
  try {
    await networkAssertion
  } catch (error) {
    networkAssertion = null
    throw error
  }
}

export const getSolanaMembershipConfig = () => {
  const network = getConfiguredSolanaNetwork()
  const isMainnet = network === 'mainnet-beta'
  return {
    network,
    rpcUrl: requiredEnv(isMainnet ? 'SOLANA_MAINNET_RPC_URL' : 'SOLANA_RPC_URL'),
    collectionAddress: publicKey(requiredEnv(isMainnet ? 'SOLANA_MAINNET_COLLECTION_ADDRESS' : 'SOLANA_COLLECTION_ADDRESS')),
  }
}

const createSolanaMembershipReader = async () => {
  const config = getSolanaMembershipConfig()
  await assertConfiguredNetwork(config.rpcUrl, config.network)
  const umi = createUmi(config.rpcUrl).use(mplCore())
  return { umi, config }
}

const createSolanaMembershipClient = async () => {
  const { umi, config } = await createSolanaMembershipReader()
  const isMainnet = config.network === 'mainnet-beta'
  if (isMainnet && !isMainnetNftOperatorConfigured()) {
    throw new Error('The IT signer is only available on the IT workstation.')
  }
  const value = isMainnet
    ? await readFile(requiredEnv('SOLANA_MAINNET_IT_KEYPAIR_PATH'), 'utf8')
    : requiredEnv('SOLANA_WALLET_PRIVATE_KEY')
  const keypair = umi.eddsa.createKeypairFromSecretKey(parseSecretKey(value.trim()))
  const signer = createSignerFromKeypair(umi, keypair)
  const configuredPublicKey = isMainnet
    ? requiredEnv('SOLANA_MAINNET_IT_AUTHORITY')
    : process.env.SOLANA_WALLET_PUBLIC_KEY?.trim()

  if (configuredPublicKey && signer.publicKey !== publicKey(configuredPublicKey)) {
    throw new Error('The signer does not match the configured Solana authority.')
  }

  umi.use(keypairIdentity(signer))
  return { umi, signer, config }
}

const confirmedSignature = (result: {
  signature: Uint8Array
  result: { value: { err: unknown } }
}) => {
  if (result.result.value.err) throw new Error(`Solana transaction failed: ${JSON.stringify(result.result.value.err)}`)
  return base58.deserialize(result.signature)[0]
}

export const mintMembershipAsset = async ({
  name,
  ownerAddress,
  uri,
}: {
  name: string
  ownerAddress?: string | null
  uri: string
}) => {
  const { umi, signer, config } = await createSolanaMembershipClient()
  const collection = await fetchCollectionV1(umi, config.collectionAddress)
  if (config.network === 'mainnet-beta' && collection.updateAuthority !== signer.publicKey) {
    throw new Error('The IT signer is not the configured collection update authority.')
  }
  const asset = generateSigner(umi)
  const owner = ownerAddress ? publicKey(ownerAddress) : signer.publicKey
  const authority = { type: 'Address' as const, address: signer.publicKey }
  const result = await create(umi, {
    asset,
    authority: signer,
    payer: signer,
    collection,
    name,
    owner,
    uri,
    plugins: [
      { type: 'PermanentFreezeDelegate', authority, frozen: true },
      { type: 'PermanentTransferDelegate', authority },
      { type: 'PermanentBurnDelegate', authority },
    ],
  }).sendAndConfirm(umi)

  return {
    assetAddress: String(asset.publicKey),
    collectionAddress: String(collection.publicKey),
    ownerAddress: String(owner),
    signature: confirmedSignature(result),
    network: config.network,
  }
}

export const updateMembershipAsset = async ({
  assetAddress,
  network,
  name,
  uri,
}: AssetOnNetwork & {
  name: string
  uri: string
}) => {
  assertAssetOnConfiguredNetwork(network)
  const { umi, signer, config } = await createSolanaMembershipClient()
  const result = await updateV2(umi, {
    asset: publicKey(assetAddress),
    authority: signer,
    collection: config.collectionAddress,
    newName: name,
    newUri: uri,
  }).sendAndConfirm(umi)

  return { signature: confirmedSignature(result), network: config.network }
}

export const claimMembershipAsset = async ({
  assetAddress,
  network,
  recipientAddress,
}: AssetOnNetwork & {
  recipientAddress: string
}) => {
  assertAssetOnConfiguredNetwork(network)
  const { umi, signer, config } = await createSolanaMembershipClient()
  const result = await transferV1(umi, {
    asset: publicKey(assetAddress),
    authority: signer,
    collection: config.collectionAddress,
    newOwner: publicKey(recipientAddress),
  }).sendAndConfirm(umi)

  return { signature: confirmedSignature(result), network: config.network }
}

export const burnMembershipAsset = async ({ assetAddress, network }: AssetOnNetwork) => {
  assertAssetOnConfiguredNetwork(network)
  const { umi, signer, config } = await createSolanaMembershipClient()
  const result = await burnV1(umi, {
    asset: publicKey(assetAddress),
    authority: signer,
    collection: config.collectionAddress,
  }).sendAndConfirm(umi)

  return { signature: confirmedSignature(result), network: config.network }
}

export const reconcileMembershipAsset = async ({ assetAddress, network }: AssetOnNetwork) => {
  assertAssetOnConfiguredNetwork(network)
  const { umi, config } = await createSolanaMembershipReader()
  const asset = await fetchAssetV1(umi, publicKey(assetAddress))
  return {
    assetAddress: String(asset.publicKey),
    ownerAddress: String(asset.owner),
    name: asset.name,
    uri: asset.uri,
    network: config.network,
  }
}

export type MembershipAssetPublicKey = PublicKey
