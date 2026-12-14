import assert from 'node:assert/strict'
import test from 'node:test'
import { load } from './helpers/load-ts-module.mjs'

const lifecycle = load('lib/nftLifecycle.ts')
const network = load('lib/server/solanaNetwork.ts', { 'server-only': {}, '@/lib/nftLifecycle': lifecycle })
const next = { NextResponse: { json: (body, init) => Response.json(body, init) } }

const withNetwork = async (value, run) => {
  const previous = process.env.SOLANA_NETWORK
  process.env.SOLANA_NETWORK = value
  try { return await run() } finally {
    if (previous === undefined) delete process.env.SOLANA_NETWORK
    else process.env.SOLANA_NETWORK = previous
  }
}

// Minimal awaitable Supabase query builder that records filters.
const queryReturning = (result, filters = []) => {
  const query = {
    select() { return query }, update() { return query }, order() { return query }, not(...args) { filters.push(['not', ...args]); return query },
    neq(...args) { filters.push(['neq', ...args]); return query }, eq(...args) { filters.push(['eq', ...args]); return query },
    async maybeSingle() { return result }, async single() { return result },
    then(resolve, reject) { return Promise.resolve(result).then(resolve, reject) },
  }
  return query
}

test('configured network defaults to devnet and rejects unknown values', async () => {
  await withNetwork('', () => assert.equal(network.getConfiguredSolanaNetwork(), 'devnet'))
  await withNetwork('mainnet-beta', () => assert.equal(network.getConfiguredSolanaNetwork(), 'mainnet-beta'))
  await withNetwork('testnet', () => assert.throws(() => network.getConfiguredSolanaNetwork()))
})

test('asset actions are refused when the asset lives on another network', async () => {
  await withNetwork('mainnet-beta', () => {
    assert.throws(() => network.assertAssetOnConfiguredNetwork('devnet'), { status: 409, message: /devnet.*mainnet-beta/ })
    assert.doesNotThrow(() => network.assertAssetOnConfiguredNetwork('mainnet-beta'))
  })
})

test('mainnet writes require the signed-in local IT workstation', async () => {
  const previousPath = process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH
  const previousVercel = process.env.VERCEL
  process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH = '/test/it-keypair.json'
  delete process.env.VERCEL
  try {
    await withNetwork('mainnet-beta', () => {
      const local = new Request('http://127.0.0.1:3000/api/nft-requests')
      const external = new Request('https://plattform.tum-blockchain.com/api/nft-requests')
      const crossOrigin = new Request(local.url, { headers: { Origin: 'https://example.com' } })
      assert.equal(network.canWriteMembershipNfts(local, true), true)
      for (const [request, signedIn] of [[local, false], [external, true], [crossOrigin, true]]) {
        assert.throws(() => network.assertNftChainWriteAccess(request, signedIn), { status: 403 })
      }
      process.env.VERCEL = '1'
      assert.throws(() => network.assertNftChainWriteAccess(local, true), { status: 403 })
    })
  } finally {
    if (previousPath === undefined) delete process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH
    else process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH = previousPath
    if (previousVercel === undefined) delete process.env.VERCEL
    else process.env.VERCEL = previousVercel
  }
})

test('hosted review approves only the pending submission the administrator reviewed', async () => {
  const filters = []
  const seen = []
  let result = { data: { id: 'request', status: 'approved' }, error: null }
  const review = load('app/api/nft-requests/[requestId]/review/route.ts', {
    'next/server': next,
    '@/lib/server/nftRequestAdmin': {
      requireNftRequestAdmin: async () => ({ user: { id: 'admin' } }),
      NftRequestAdminError: class extends Error {},
    },
    '@/lib/supabase/server': { createSupabaseServerClient: async () => ({}) },
    '@/lib/server/supabaseAdmin': {
      getSupabaseAdminClient: () => ({
        from(table) {
          assert.equal(table, 'nft_requests')
          const query = queryReturning(result, filters)
          query.update = data => { seen.push(data); return query }
          return query
        },
      }),
    },
  })
  const approve = consentReceiptId => review.POST(
    new Request('https://plattform.tum-blockchain.com/api/nft-requests/request/review', {
      method: 'POST', body: JSON.stringify({ status: 'approved', consentReceiptId }),
    }),
    { params: Promise.resolve({ requestId: 'request' }) },
  )
  assert.equal((await approve(null)).status, 400)
  assert.equal(seen.length, 0)
  assert.equal((await approve('receipt')).status, 200)
  assert.equal(seen[0].reviewed_by, 'admin')
  assert.equal(seen[0].status, 'approved')
  assert.deepEqual([...filters[1]], ['eq', 'status', 'pending'])
  assert.deepEqual([...filters[3]], ['eq', 'consent_receipt_id', 'receipt'])
  result = { data: null, error: null }
  assert.equal((await approve('old receipt')).status, 409)
})

test('signer functions refuse an asset from another network before contacting Solana', async () => {
  const solana = load('lib/server/solanaMembership.ts', {
    'node:fs/promises': {},
    'server-only': {}, '@metaplex-foundation/mpl-core': {}, '@metaplex-foundation/umi': {}, '@metaplex-foundation/umi-bundle-defaults': {},
    '@/lib/server/solanaNetwork': network,
  })
  await withNetwork('mainnet-beta', async () => {
    const devnet = { assetAddress: 'asset', network: 'devnet' }
    for (const call of [
      () => solana.updateMembershipAsset({ ...devnet, name: 'n', uri: 'u' }),
      () => solana.claimMembershipAsset({ ...devnet, recipientAddress: 'wallet' }),
      () => solana.burnMembershipAsset(devnet),
      () => solana.reconcileMembershipAsset(devnet),
    ]) await assert.rejects(call, { status: 409 })
  })
})

test('reconciliation only checks assets on the configured network', async () => {
  const filters = []
  const checked = []
  const rows = [{ id: 'r', asset_address: 'asset', owner_address: 'owner', metadata_url: 'uri', chain_network: 'mainnet-beta' }]
  const supabase = { from: () => queryReturning({ data: rows, error: null }, filters) }
  const reconcile = load('lib/server/reconcileMembershipNfts.ts', {
    'server-only': {}, '@/lib/supabase/server': {}, '@/lib/server/solanaNetwork': network,
    '@/lib/server/solanaMembership': {
      reconcileMembershipAsset: async (asset) => { checked.push(asset); return { ownerAddress: 'owner', uri: 'uri' } },
    },
  })
  await withNetwork('mainnet-beta', async () => {
    const results = await reconcile.reconcileMembershipNfts(supabase)
    assert.deepEqual(JSON.parse(JSON.stringify(results)), [{ requestId: 'r', ok: true, message: null }])
  })
  assert.deepEqual([...filters.find(([kind, column]) => kind === 'eq' && column === 'chain_network')], ['eq', 'chain_network', 'mainnet-beta'])
  assert.deepEqual(JSON.parse(JSON.stringify(checked)), [{ assetAddress: 'asset', network: 'mainnet-beta' }])
})

test('mint/update, lifecycle and claim routes refuse a devnet asset on mainnet before any side effect', async () => {
  const sideEffects = []
  const record = {
    request: { id: 'r', member_id: 7, asset_address: 'asset', asset_state: 'active', chain_network: 'devnet', claim_wallet_address: 'wallet', display_name: 'Ada L.' },
    member: { status: 'Active' },
  }
  const dataClient = { from: () => queryReturning({ data: record.request, error: null }) }
  const deps = {
    'next/server': next,
    '@/lib/nftLifecycle': lifecycle,
    '@/lib/solanaAddress': { isSolanaPublicKey: () => true },
    '@/lib/server/solanaNetwork': network,
    '@/lib/supabase/server': { createSupabaseServerClient: async () => ({}) },
    '@/lib/server/supabaseAdmin': { getSupabaseAdminClient: () => dataClient },
    '@/lib/server/nftRequestAdmin': { requireNftRequestAdmin: async () => ({ user: { id: 'admin' } }), NftRequestAdminError: class extends Error {} },
    '@/lib/server/nftPublicationConsent': {
      NftPublicationConsentError: class extends Error {},
      requireNftPublicationConsent: async () => sideEffects.push('consent'),
    },
    '@/lib/server/nftChainOperation': {
      startNftChainOperation: async () => { sideEffects.push('operation'); return 'op' },
      confirmNftChainOperation: async () => sideEffects.push('confirm'),
      failNftChainOperation: async () => sideEffects.push('fail'),
    },
    '@/lib/server/membershipNftAssets': {
      loadMembershipNftRecord: async () => record,
      renderAndUploadMembershipAssets: async () => sideEffects.push('render'),
      deleteMembershipPublicAssets: async () => sideEffects.push('delete'),
      deleteMembershipSourceImages: async () => sideEffects.push('delete'),
      deleteSupersededMembershipPublicAssets: async () => sideEffects.push('delete'),
      deleteSupersededMembershipSourceImages: async () => sideEffects.push('delete'),
    },
    '@/lib/server/solanaMembership': new Proxy({}, { get: () => async () => sideEffects.push('chain') }),
  }
  const routes = [
    [load('app/api/nft-requests/[requestId]/mint/route.ts', deps), {}],
    [load('app/api/nft-requests/[requestId]/lifecycle/route.ts', deps), { action: 'revoke' }],
    [load('app/api/nft-requests/[requestId]/claim/route.ts', deps), {}],
  ]
  await withNetwork('mainnet-beta', async () => {
    for (const [route, body] of routes) {
      const response = await route.POST(
        new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) }),
        { params: Promise.resolve({ requestId: 'r' }) }
      )
      assert.equal(response.status, 409)
      assert.match((await response.json()).error, /devnet/)
    }
    record.request.chain_network = 'mainnet-beta'
    for (const [route, body] of routes) {
      const response = await route.POST(
        new Request('https://plattform.tum-blockchain.com/api', { method: 'POST', body: JSON.stringify(body) }),
        { params: Promise.resolve({ requestId: 'r' }) }
      )
      assert.equal(response.status, 403)
      assert.match((await response.json()).error, /IT workstation/)
    }
    const previousPath = process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH
    const previousVercel = process.env.VERCEL
    process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH = '/test/it-keypair.json'
    delete process.env.VERCEL
    try {
      record.request.status = 'pending'
      const response = await routes[0][0].POST(
        new Request('http://127.0.0.1:3000/api', { method: 'POST', body: '{}' }),
        { params: Promise.resolve({ requestId: 'r' }) },
      )
      assert.equal(response.status, 409)
      assert.match((await response.json()).error, /approve the request/i)
    } finally {
      if (previousPath === undefined) delete process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH
      else process.env.SOLANA_MAINNET_IT_KEYPAIR_PATH = previousPath
      if (previousVercel === undefined) delete process.env.VERCEL
      else process.env.VERCEL = previousVercel
    }
  })
  assert.deepEqual(sideEffects, [])
})

test('member and board APIs expose the configured network for the devnet label', async () => {
  const dataClient = { from: () => queryReturning({ data: [], error: null }) }
  const current = load('app/api/nft-requests/current/route.ts', {
    'next/server': next,
    '@/lib/nftLegal': {}, '@/lib/nftRequestConstants': {}, '@/lib/solanaAddress': {}, '@/lib/nftLifecycle': lifecycle,
    '@/lib/server/nftPublicationConsent': { hasCurrentNftConsent: async () => true },
    '@/lib/server/nftRequestCurrentMember': {
      resolveCurrentNftRequestMember: async () => ({ member: { ID: 7 }, dataClient: { from: () => queryReturning({ data: null, error: null }) } }),
      NftRequestCurrentMemberError: class extends Error {},
    },
    '@/lib/supabase/server': { createSupabaseServerClient: async () => ({}) },
    '@/lib/server/solanaNetwork': network,
  })
  const queue = load('app/api/nft-requests/admin-queue/route.ts', {
    'next/server': next,
    '@/lib/server/nftRequestAdmin': { requireNftRequestAdmin: async () => ({}), NftRequestAdminError: class extends Error {} },
    '@/lib/server/supabaseAdmin': { getSupabaseAdminClient: () => dataClient },
    '@/lib/supabase/server': { createSupabaseServerClient: async () => ({}) },
    '@/lib/server/solanaNetwork': network,
  })
  for (const value of ['devnet', 'mainnet-beta']) {
    await withNetwork(value, async () => {
      for (const handler of [current.GET, queue.GET]) {
        const response = await handler(new Request('http://localhost/api'))
        assert.equal((await response.json()).network, value)
      }
    })
  }
})
