import assert from 'node:assert/strict'
import {
  burnV1,
  create,
  createCollection,
  fetchAssetV1,
  fetchCollectionV1,
  mplCore,
  transferV1,
  updatePlugin,
  updateV2,
} from '@metaplex-foundation/mpl-core'
import { generateSigner, keypairIdentity, sol } from '@metaplex-foundation/umi'
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults'

const endpoint = new URL(process.argv[2] ?? 'http://127.0.0.1:18899')
if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1') {
  throw new Error('Run this test against a disposable local validator.')
}
const commitment = 'confirmed'
const umi = createUmi(endpoint.href, { commitment }).use(mplCore())
const it = generateSigner(umi)
const member = generateSigner(umi)
const collection = generateSigner(umi)
const asset = generateSigner(umi)
const clubAsset = generateSigner(umi)
const authority = { type: 'Address', address: it.publicKey }
umi.use(keypairIdentity(it))
await umi.rpc.airdrop(it.publicKey, sol(1), { commitment })

async function send(builder) {
  const { result } = await builder.sendAndConfirm(umi, {
    send: { preflightCommitment: commitment },
    confirm: { commitment },
  })
  if (result.value.err) throw new Error(JSON.stringify(result.value.err))
}

const name = 'Synthetic TBC Membership'
const uri = 'https://example.invalid/nft.json'
await send(createCollection(umi, { collection, name, uri, payer: it, updateAuthority: it.publicKey }))
const collectionData = await fetchCollectionV1(umi, collection.publicKey, { commitment })

const mint = (asset, owner) =>
  send(
    create(umi, {
      asset,
      collection: collectionData,
      name,
      uri,
      authority: it,
      payer: it,
      owner,
      plugins: [
        { type: 'PermanentFreezeDelegate', authority, frozen: true },
        { type: 'PermanentTransferDelegate', authority },
        { type: 'PermanentBurnDelegate', authority },
      ],
    }),
  )

const sponsorBefore = await umi.rpc.getBalance(it.publicKey, { commitment })
await mint(asset, member.publicKey)
await mint(clubAsset, it.publicKey)
assert.equal((await umi.rpc.getBalance(member.publicKey, { commitment })).basisPoints, 0n)
assert.ok((await umi.rpc.getBalance(it.publicKey, { commitment })).basisPoints < sponsorBefore.basisPoints)
assert.equal((await fetchAssetV1(umi, clubAsset.publicKey, { commitment })).owner, it.publicKey)

const assetArgs = { asset: asset.publicKey, collection: collection.publicKey }
const read = () => fetchAssetV1(umi, asset.publicKey, { commitment })
const original = await read()
assert.equal(original.owner, member.publicKey)
assert.deepEqual(original.updateAuthority, { type: 'Collection', address: collection.publicKey })
assert.equal(original.permanentFreezeDelegate.frozen, true)
assert.deepEqual(original.permanentTransferDelegate.authority, authority)
assert.deepEqual(original.permanentBurnDelegate.authority, authority)

await assert.rejects(send(transferV1(umi, { ...assetArgs, authority: member, newOwner: it.publicKey })))
await assert.rejects(
  send(
    updatePlugin(umi, {
      ...assetArgs,
      authority: member,
      plugin: { type: 'PermanentFreezeDelegate', frozen: false },
    }),
  ),
)
await assert.rejects(send(updateV2(umi, { ...assetArgs, authority: member, newName: 'Unauthorized change' })))

const updatedUri = 'https://example.invalid/nft-v2.json'
await send(updateV2(umi, { ...assetArgs, authority: it, newName: 'TBC Alumni', newUri: updatedUri }))
assert.equal((await read()).uri, updatedUri)
await send(transferV1(umi, { ...assetArgs, authority: it, newOwner: it.publicKey }))
const transferred = await read()
assert.equal(transferred.owner, it.publicKey)
assert.equal(transferred.permanentFreezeDelegate.frozen, true)
await send(burnV1(umi, { ...assetArgs, authority: it }))
await assert.rejects(read())

console.log(
  'Verified club-sponsored mints, both destinations, frozen IT-only transfers, metadata updates, and revocation.',
)
