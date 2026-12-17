import process from 'node:process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createClient } from '@supabase/supabase-js'
import { createCollection, deserializeCollectionV1, mplCore } from '@metaplex-foundation/mpl-core'
import { base58, createSignerFromKeypair, generateSigner, keypairIdentity, publicKey } from '@metaplex-foundation/umi'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'

if (existsSync('.env.local')) process.loadEnvFile('.env.local')

const required = (key) => {
  const value = process.env[key]?.trim()
  if (!value) throw new Error(`Missing required environment variable: ${key}`)
  return value
}

const network = process.env.SOLANA_NETWORK?.trim() || 'devnet'
const isMainnet = network === 'mainnet-beta'
const genesisHashes = {
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
}
if (!genesisHashes[network]) throw new Error('SOLANA_NETWORK must be devnet or mainnet-beta.')
const rpcUrl = required(isMainnet ? 'SOLANA_MAINNET_RPC_URL' : 'SOLANA_RPC_URL')
const genesisResponse = await fetch(rpcUrl, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getGenesisHash' }),
})
const genesisPayload = await genesisResponse.json()
if (genesisPayload.result !== genesisHashes[network]) {
  throw new Error(`SOLANA_NETWORK ${network} does not match the configured RPC.`)
}

const secretValue = isMainnet
  ? await readFile(required('SOLANA_MAINNET_IT_KEYPAIR_PATH'), 'utf8')
  : required('SOLANA_WALLET_PRIVATE_KEY')
const secretKey = secretValue.startsWith('[') ? Uint8Array.from(JSON.parse(secretValue)) : base58.serialize(secretValue)
const umi = createUmi(rpcUrl).use(mplCore())
const authority = createSignerFromKeypair(umi, umi.eddsa.createKeypairFromSecretKey(secretKey))
umi.use(keypairIdentity(authority))

const name = 'TUM Blockchain Club Membership'
if (isMainnet && authority.publicKey !== publicKey(required('SOLANA_MAINNET_IT_AUTHORITY'))) {
  throw new Error('The keypair does not match the configured IT authority.')
}

const collection = isMainnet
  ? createSignerFromKeypair(
      umi,
      umi.eddsa.createKeypairFromSecretKey(
        Uint8Array.from(JSON.parse(await readFile(required('SOLANA_MAINNET_COLLECTION_KEYPAIR_PATH'), 'utf8'))),
      ),
    )
  : generateSigner(umi)
const uri = isMainnet ? required('SOLANA_MAINNET_COLLECTION_METADATA_URI') : await uploadCollectionMetadata()
if (new URL(uri).protocol !== 'https:' && isMainnet) throw new Error('Mainnet collection metadata must use HTTPS.')

const existing = await umi.rpc.getAccount(collection.publicKey, { commitment: 'confirmed' })
if (existing.exists) {
  const state = deserializeCollectionV1(existing)
  if (
    existing.owner !== umi.programs.getPublicKey('mplCore') ||
    state.updateAuthority !== authority.publicKey ||
    state.uri !== uri ||
    state.name !== name
  ) {
    throw new Error('The collection address already exists with different settings.')
  }
  console.log(
    JSON.stringify(
      { collectionAddress: collection.publicKey, updateAuthority: state.updateAuthority, alreadyExists: true },
      null,
      2,
    ),
  )
  process.exit(0)
}

const builder = createCollection(umi, {
  collection,
  name,
  uri,
  updateAuthority: authority.publicKey,
})

if (isMainnet) {
  const transaction = await builder.buildWithLatestBlockhash(umi)
  const simulation = await umi.rpc.call('simulateTransaction', [
    Buffer.from(umi.transactions.serialize(transaction)).toString('base64'),
    {
      encoding: 'base64',
      commitment: 'confirmed',
      sigVerify: false,
      accounts: { addresses: [authority.publicKey], encoding: 'base64' },
    },
  ])
  if (simulation.value.err) throw new Error(`Collection simulation failed: ${JSON.stringify(simulation.value.err)}`)
  const before = await umi.rpc.getBalance(authority.publicKey, { commitment: 'confirmed' })
  const after = simulation.value.accounts?.[0]
  if (!after) throw new Error('The collection simulation did not return the payer balance.')
  console.log(
    JSON.stringify(
      {
        collectionAddress: collection.publicKey,
        updateAuthority: authority.publicKey,
        estimatedDebitLamports: String(before.basisPoints - BigInt(after.lamports)),
        mode: process.argv.includes('--execute') ? 'execute' : 'simulation',
      },
      null,
      2,
    ),
  )
  if (!process.argv.includes('--execute')) process.exit(0)
}

const result = await builder.sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } })
if (result.result.value.err)
  throw new Error(`Collection transaction failed: ${JSON.stringify(result.result.value.err)}`)
const confirmed = await umi.rpc.getAccount(collection.publicKey, { commitment: 'confirmed' })
if (!confirmed.exists || deserializeCollectionV1(confirmed).updateAuthority !== authority.publicKey) {
  throw new Error('Could not verify the collection update authority after confirmation.')
}

console.log(
  JSON.stringify(
    {
      collectionAddress: collection.publicKey,
      updateAuthority: authority.publicKey,
      transactionSignature: base58.deserialize(result.signature)[0],
    },
    null,
    2,
  ),
)

async function uploadCollectionMetadata() {
  const supabase = createClient(required('NEXT_PUBLIC_SUPABASE_URL'), required('SUPABASE_SERVICE_ROLE_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const logo = await readFile(path.join(process.cwd(), 'public', 'images', 'brand', 'tbc-logo.png'))
  const bucket = supabase.storage.from('nft-public-assets')
  const { error: logoError } = await bucket.upload('collection/logo.png', logo, {
    contentType: 'image/png',
    upsert: true,
  })
  if (logoError) throw new Error(logoError.message)
  const { data: logoPublic } = bucket.getPublicUrl('collection/logo.png')
  const metadata = {
    name,
    symbol: 'TBC',
    description: 'Official TUM Blockchain Club membership NFT collection',
    image: logoPublic.publicUrl,
    external_url: process.env.NEXT_PUBLIC_APP_URL?.trim() || undefined,
    properties: { category: 'image', files: [{ uri: logoPublic.publicUrl, type: 'image/png' }] },
  }
  const { error: metadataError } = await bucket.upload(
    'collection/metadata.json',
    Buffer.from(JSON.stringify(metadata)),
    {
      contentType: 'application/json',
      upsert: true,
    },
  )
  if (metadataError) throw new Error(metadataError.message)
  return bucket.getPublicUrl('collection/metadata.json').data.publicUrl
}
