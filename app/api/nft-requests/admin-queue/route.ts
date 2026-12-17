import { NextResponse } from 'next/server'
import { NftRequestAdminError, requireNftRequestAdmin } from '@/lib/server/nftRequestAdmin'
import { getSupabaseAdminClient } from '@/lib/server/supabaseAdmin'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import {
  canPublishMembershipNfts,
  canWriteMembershipNfts,
  getConfiguredSolanaNetwork,
} from '@/lib/server/solanaNetwork'

type RequestRow = {
  id: string
  member_id: number | string
  status: string
  display_name: string
  fun_facts: string | null
  image_path: string
  image_url: string
  created_at: string
  reviewed_at: string | null
  reviewed_by: string | null
  review_note: string | null
  mint_tx_hash: string | null
  [key: string]: unknown
}

type MemberSummary = {
  id: number
  name: string | null
  email: string | null
  department: string | null
  picture: unknown | null
  degree_at_uni: string | null
  highlight: string | null
  status: string | null
  batch: string | null
}

const normalizeMemberId = (value: number | string) => {
  const normalized = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(normalized) ? normalized : 0
}

const normalizeMember = (member: Record<string, unknown>): MemberSummary => {
  const rawId = member.ID ?? member.id
  const normalizedId = typeof rawId === 'number' ? rawId : typeof rawId === 'string' ? Number(rawId) : 0

  const rawName = member.Name ?? member.name
  const rawEmail = member['TBC Email'] ?? member.tbc_email ?? member.email
  const rawDepartment = member.Department ?? member.department
  const rawPicture = member.Picture ?? member.picture ?? null
  const rawDegreeAtUni = member.degree_at_uni ?? null
  const rawHighlight = member.highlight ?? null
  const rawStatus = member.Status ?? member.status ?? null
  const rawBatch = member.Batch ?? member.batch ?? null

  return {
    id: Number.isFinite(normalizedId) ? normalizedId : 0,
    name: typeof rawName === 'string' ? rawName.trim() || null : null,
    email: typeof rawEmail === 'string' ? rawEmail.trim() || null : null,
    department: typeof rawDepartment === 'string' ? rawDepartment.trim() || null : null,
    picture: rawPicture,
    degree_at_uni: typeof rawDegreeAtUni === 'string' ? rawDegreeAtUni.trim() || null : null,
    highlight: typeof rawHighlight === 'string' ? rawHighlight.trim() || null : null,
    status: typeof rawStatus === 'string' ? rawStatus.trim() || null : null,
    batch: rawBatch == null ? null : String(rawBatch),
  }
}

export async function GET(request: Request) {
  try {
    const authClient = await createSupabaseServerClient()
    const { user, isItBoardMember } = await requireNftRequestAdmin(authClient, request)

    const dataClient = getSupabaseAdminClient() ?? authClient
    const headers = { 'Cache-Control': 'private, no-store' }
    if (new URL(request.url).searchParams.get('view') === 'pending') {
      const { data, error } = await dataClient
        .from('nft_requests')
        .select('id')
        .eq('status', 'pending')
        .neq('asset_state', 'burned')
        .limit(1)
      if (error) {
        return NextResponse.json({ error: 'Could not check for pending NFT approvals.' }, { status: 500, headers })
      }
      return NextResponse.json({ hasPending: Boolean(data?.length) }, { headers })
    }

    const { data: requestRows, error: requestError } = await dataClient
      .from('nft_requests')
      .select('*')
      .order('created_at', { ascending: false })

    if (requestError) {
      console.error(
        '[nft-admin-queue] request query failed:',
        requestError.message,
        requestError.details,
        requestError.hint,
      )
      return NextResponse.json({ error: requestError.message || 'Could not load NFT requests.' }, { status: 500 })
    }

    const requests = ((requestRows ?? []) as RequestRow[]).map((request) => ({
      ...request,
      member_id: normalizeMemberId(request.member_id),
    }))

    const memberIds = [...new Set(requests.map((request) => request.member_id))]
    let membersById = new Map<number, MemberSummary>()

    if (memberIds.length > 0) {
      const { data: memberRows, error: memberError } = await dataClient
        .from('members_main')
        .select('id, Name, Picture, Department, "TBC Email", degree_at_uni, highlight, Status, Batch')
        .in('id', memberIds)

      if (memberError) {
        console.error(
          '[nft-admin-queue] member query failed:',
          memberError.message,
          memberError.details,
          memberError.hint,
        )
        return NextResponse.json(
          { error: memberError.message || 'Could not load member details for NFT requests.' },
          { status: 500 },
        )
      }

      membersById = new Map(
        ((memberRows ?? []) as Record<string, unknown>[])
          .map((member) => normalizeMember(member))
          .map((member) => [member.id, member] as const),
      )
    }

    return NextResponse.json(
      {
        network: getConfiguredSolanaNetwork(),
        publicationEnabled: canPublishMembershipNfts(request, Boolean(user)),
        chainWritesEnabled: canWriteMembershipNfts(request, Boolean(user), isItBoardMember),
        requests: requests.map((request) => ({
          ...request,
          member: membersById.get(request.member_id) ?? null,
        })),
      },
      { headers },
    )
  } catch (error) {
    console.error('[nft-admin-queue] unexpected error:', error)
    if (error instanceof NftRequestAdminError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    const message = error instanceof Error ? error.message : 'Could not load the admin NFT queue.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
