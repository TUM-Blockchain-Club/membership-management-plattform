import { Buffer } from 'node:buffer'
import { Keypair, Transaction } from 'npm:@solana/web3.js@1.98.4'
import postgres from 'npm:postgres@3.4.7'

const vaultHost = 'zjivwanjkxahxsqhmziz.supabase.co'
const secretName = 'solana.membership_it_wallet'
const authority = '361P9Ec2bcUYv6Zpd11dbjCgLBNiBT5qbbzPvJTR8GL1'
const collection = 'BhFmFZjxWVCLayALGi3oS59aaPTYNpJRMtYqNo17YLqf'
const metaplexCore = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d'
const authorityIndexByInstruction = new Map([
  [20, 2], // CreateV2
  [30, 3], // UpdateV2
  [14, 3], // TransferV1
  [12, 3], // BurnV1
])

const databaseUrl = Deno.env.get('SUPABASE_DB_URL')
const database = databaseUrl ? postgres(databaseUrl, {
  prepare: false, max: 1, connect_timeout: 5, ssl: { rejectUnauthorized: true },
}) : null

function equalCredential(supplied: string, candidate: unknown) {
  if (typeof candidate !== 'string' || supplied.length !== candidate.length) return false
  let mismatch = 0
  for (let index = 0; index < candidate.length; index++) mismatch |= supplied.charCodeAt(index) ^ candidate.charCodeAt(index)
  return mismatch === 0
}

function hasServiceCredential(header: string | null) {
  const supplied = header?.startsWith('Bearer ') ? header.slice(7) : ''
  if (!supplied || supplied.length > 512) return false
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (equalCredential(supplied, legacy)) return true
  const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, unknown>
  return Object.values(secretKeys).some(candidate => equalCredential(supplied, candidate))
}

function validateTransaction(transaction: Transaction) {
  const [instruction] = transaction.instructions
  if (transaction.feePayer?.toBase58() !== authority || transaction.instructions.length !== 1
    || instruction?.programId.toBase58() !== metaplexCore) return false
  const signerIndex = authorityIndexByInstruction.get(instruction.data[0])
  if (signerIndex === undefined || instruction.keys[1]?.pubkey.toBase58() !== collection) return false
  const signer = instruction.keys[signerIndex]
  return signer?.isSigner === true && signer.pubkey.toBase58() === authority
}

Deno.serve(async request => {
  if (request.method !== 'POST') return new Response(null, { status: 405 })
  try {
    if (!hasServiceCredential(request.headers.get('authorization'))) return new Response(null, { status: 401 })
    if (!database || new URL(Deno.env.get('SUPABASE_URL') ?? '').hostname !== vaultHost) {
      return new Response(null, { status: 503 })
    }

    let transaction: Transaction
    try {
      const { transaction: encoded } = await request.json()
      if (typeof encoded !== 'string' || encoded.length > 1644 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        return new Response(null, { status: 400 })
      }
      transaction = Transaction.from(Buffer.from(encoded, 'base64'))
    } catch {
      return new Response(null, { status: 400 })
    }
    if (!validateTransaction(transaction)) return new Response(null, { status: 403 })

    const [entry] = await database`select public.get_provisioning_secret(${secretName}) as secret`
    if (typeof entry?.secret !== 'string') return new Response(null, { status: 503 })
    const stored: unknown = JSON.parse(entry.secret)
    if (!Array.isArray(stored) || stored.length !== 64 ||
      stored.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      return new Response(null, { status: 503 })
    }

    const signer = Keypair.fromSecretKey(Uint8Array.from(stored))
    if (signer.publicKey.toBase58() !== authority) return new Response(null, { status: 503 })
    transaction.partialSign(signer)
    const signature = transaction.signatures.find(entry => entry.publicKey.equals(signer.publicKey))?.signature
    if (!signature) return new Response(null, { status: 503 })
    return Response.json({ signature: signature.toString('base64') }, { headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return new Response(null, { status: 503 })
  }
})
