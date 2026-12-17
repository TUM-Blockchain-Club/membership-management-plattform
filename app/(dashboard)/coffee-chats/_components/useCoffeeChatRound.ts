'use client'

import { useCallback, useContext, useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { DashboardContext } from '@/app/(dashboard)/_shell/DashboardContext'
import { isCoffeeChatsDemoClient, runPairing } from '@/lib/coffeeChats'
import { MemberInfo, SignupItem, PairItem, RoundDetails, DraftPair } from './coffeeChatRoundTypes'

export function useCoffeeChatRound(roundId: string) {
  const router = useRouter()
  const dashboard = useContext(DashboardContext)
  const canManageCoffeeChats = dashboard?.canManageCoffeeChats ?? false

  const [loading, setLoading] = useState(true)
  const [isPending, startTransition] = useTransition()

  const [round, setRound] = useState<RoundDetails | null>(null)
  const [signups, setSignups] = useState<SignupItem[]>([])
  const [pairs, setPairs] = useState<PairItem[]>([])
  const [leftoutMembers, setLeftoutMembers] = useState<MemberInfo[]>([])
  const [allMembers, setAllMembers] = useState<MemberInfo[]>([])

  // Manual pair drafting before pairing
  const [draftPairs, setDraftPairs] = useState<DraftPair[]>([])
  const [selectedPerson1, setSelectedPerson1] = useState<string>('')
  const [selectedPerson2, setSelectedPerson2] = useState<string>('')
  const [selectedPerson3, setSelectedPerson3] = useState<string>('')
  const [showPerson3, setShowPerson3] = useState<boolean>(false)

  // Replace member modal state
  const [replaceTarget, setReplaceTarget] = useState<{
    pairId: string
    pairNumber: number
    spot: 'person1' | 'person2' | 'person3'
    currentMember: MemberInfo
    partnerName: string
  } | null>(null)
  const [newReplacementMemberId, setNewReplacementMemberId] = useState<string>('')

  const loadRoundData = useCallback(async () => {
    if (isCoffeeChatsDemoClient()) {
      await Promise.resolve()
      const isAugust = roundId.includes('august')
      const mockRound: RoundDetails = {
        id: roundId,
        month: isAugust ? '2026-08' : '2026-07',
        status: isAugust ? 'open' : 'paired',
        signupDeadline: '2026-08-21T21:59:00.000Z',
        meetDeadline: '2026-08-31T21:59:00.000Z',
        createdAt: '2026-08-01T09:00:00.000Z',
        pairingDate: isAugust ? null : '2026-07-12T14:30:00.000Z',
      }

      const mockMembers: MemberInfo[] = [
        {
          id: 1,
          name: 'Yesi Demo',
          department: 'Web3 Talents',
          email: 'yesi.demo@tum-blockchain.com',
          interests: ['Blockchain', 'DeFi'],
        },
        {
          id: 2,
          name: 'Alex Morgan',
          department: 'IT & Development',
          email: 'alex.morgan@tum-blockchain.com',
          interests: ['Software Dev', 'AI'],
        },
        {
          id: 3,
          name: 'Mina Bauer',
          department: 'Research',
          email: 'mina.bauer@tum-blockchain.com',
          interests: ['Cryptography', 'ZK'],
        },
        {
          id: 4,
          name: 'Jonas Keller',
          department: 'Industry',
          email: 'jonas.keller@tum-blockchain.com',
          interests: ['Ventures', 'FinTech'],
        },
        {
          id: 5,
          name: 'Elena Rost',
          department: 'Events',
          email: 'elena.rost@tum-blockchain.com',
          interests: ['Marketing', 'Events'],
        },
        {
          id: 6,
          name: 'Lucas Meyer',
          department: 'Education',
          email: 'lucas.meyer@tum-blockchain.com',
          interests: ['Education', 'Solidity'],
        },
        {
          id: 7,
          name: 'Sophie Weber',
          department: 'IT & Development',
          email: 'sophie.weber@tum-blockchain.com',
          interests: ['Frontend', 'UI/UX'],
        },
      ]

      const mockSignups: SignupItem[] = mockMembers.map((m, idx) => ({
        id: `signup-${m.id}`,
        memberId: m.id,
        signedUpAt: `2026-08-0${idx + 2}T10:00:00.000Z`,
        name: m.name,
        department: m.department,
        email: m.email,
        interests: m.interests ?? [],
      }))

      setRound(mockRound)
      setSignups(mockSignups)
      setAllMembers(mockMembers)

      if (!isAugust) {
        setPairs([
          {
            id: 'pair-1',
            roundId,
            status: 'pending',
            createdAt: '2026-07-12T14:30:00.000Z',
            person1: mockMembers[0],
            person2: mockMembers[1],
            person3: null,
            icebreakers: ['What pulled you into crypto?'],
          },
          {
            id: 'pair-2',
            roundId,
            status: 'pending',
            createdAt: '2026-07-12T14:30:00.000Z',
            person1: mockMembers[2],
            person2: mockMembers[3],
            person3: null,
            icebreakers: ['Favourite Munich coffee spot?'],
          },
          {
            id: 'pair-3',
            roundId,
            status: 'pending',
            createdAt: '2026-07-12T14:30:00.000Z',
            person1: mockMembers[4],
            person2: mockMembers[5],
            person3: null,
            icebreakers: ['Favourite Munich coffee spot?'],
          },
        ])
        setLeftoutMembers([mockMembers[6]]) // Sophie is odd/left out
      } else {
        setPairs([])
        setLeftoutMembers([])
      }

      setLoading(false)
      return
    }

    try {
      const res = await fetch(`/api/coffee-chats/rounds/${roundId}`)
      const data = (await res.json()) as {
        ok?: boolean
        round?: RoundDetails
        signups?: SignupItem[]
        pairs?: PairItem[]
        leftoutMembers?: MemberInfo[]
        allMembers?: MemberInfo[]
        error?: string
      }

      if (!res.ok || !data.ok || !data.round) {
        toast.error(data.error ?? 'Failed to load round details.')
        setLoading(false)
        return
      }

      setRound(data.round)
      setSignups(data.signups ?? [])
      setPairs(data.pairs ?? [])
      setLeftoutMembers(data.leftoutMembers ?? [])
      setAllMembers(data.allMembers ?? [])
    } catch (err) {
      console.error('[CoffeeChatRoundDetailView] error loading round:', err)
      toast.error('An error occurred while loading round details.')
    } finally {
      setLoading(false)
    }
  }, [roundId])

  useEffect(() => {
    if (!canManageCoffeeChats) {
      router.replace('/coffee-chats')
      return
    }
    const load = async () => {
      await loadRoundData()
    }
    void load()
  }, [canManageCoffeeChats, router, loadRoundData])

  // Registered members that are not yet placed into draft pairs
  const draftPairedMemberIds = useMemo(() => {
    const ids = new Set<number>()
    for (const dp of draftPairs) {
      ids.add(dp.person1Id)
      ids.add(dp.person2Id)
      if (dp.person3Id) ids.add(dp.person3Id)
    }
    return ids
  }, [draftPairs])

  const availableSignupsForDraft = useMemo(() => {
    return signups.filter((s) => !draftPairedMemberIds.has(s.memberId))
  }, [signups, draftPairedMemberIds])

  // Leftout members during draft phase (if any signups remain unassigned)
  const draftLeftoutSignups = useMemo(() => {
    if (draftPairs.length === 0) return []
    return signups.filter((s) => !draftPairedMemberIds.has(s.memberId))
  }, [signups, draftPairedMemberIds, draftPairs])

  function handleAddDraftPair() {
    if (!selectedPerson1 || !selectedPerson2) {
      toast.error('Please select both members for the pair.')
      return
    }
    if (selectedPerson1 === selectedPerson2) {
      toast.error('Cannot pair a member with themselves.')
      return
    }
    const p1 = Number(selectedPerson1)
    const p2 = Number(selectedPerson2)
    const p3 = selectedPerson3 ? Number(selectedPerson3) : null

    if (p3 && (p3 === p1 || p3 === p2)) {
      toast.error('Third person must be distinct.')
      return
    }

    setDraftPairs((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        person1Id: p1,
        person2Id: p2,
        person3Id: p3,
      },
    ])

    setSelectedPerson1('')
    setSelectedPerson2('')
    setSelectedPerson3('')
    setShowPerson3(false)
    toast.success('Pair added to draft.')
  }

  function handleRemoveDraftPair(id: string) {
    setDraftPairs((prev) => prev.filter((p) => p.id !== id))
  }

  function handleAutoDraftPairs() {
    if (signups.length < 2) {
      toast.error('Need at least 2 signups to pair.')
      return
    }

    startTransition(async () => {
      try {
        let results: Array<Omit<DraftPair, 'id'>>
        if (isCoffeeChatsDemoClient()) {
          results = runPairing(
            signups.map((s) => ({
              id: s.memberId,
              interests: s.interests,
              alreadyKnow: [],
              priorPartners: [],
            })),
          )
        } else {
          const response = await fetch('/api/coffee-chats/run-pairing', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ roundId, preview: true }),
          })
          const data = (await response.json()) as {
            ok?: boolean
            pairs?: Array<Omit<DraftPair, 'id'>>
            error?: string
          }
          if (!response.ok || !data.ok || !data.pairs) {
            toast.error(data.error ?? 'Could not suggest pairs.')
            return
          }
          results = data.pairs
        }

        const newDrafts = results.map((pair) => ({ ...pair, id: crypto.randomUUID() }))
        setDraftPairs(newDrafts)
        toast.success(`Drafted ${newDrafts.length} pairs from ${signups.length} signups.`)
      } catch {
        toast.error('Could not suggest pairs. Please try again.')
      }
    })
  }

  function handleCommitPairing(custom = false) {
    startTransition(async () => {
      if (isCoffeeChatsDemoClient()) {
        const demoPairs: PairItem[] = (
          custom && draftPairs.length > 0
            ? draftPairs
            : [
                { id: 'dp-1', person1Id: 1, person2Id: 2, person3Id: null },
                { id: 'dp-2', person1Id: 3, person2Id: 4, person3Id: null },
                { id: 'dp-3', person1Id: 5, person2Id: 6, person3Id: null },
              ]
        ).map((dp, idx) => {
          const m1 = allMembers.find((m) => m.id === dp.person1Id)!
          const m2 = allMembers.find((m) => m.id === dp.person2Id)!
          const m3 = dp.person3Id ? allMembers.find((m) => m.id === dp.person3Id) : null
          return {
            id: `pair-${idx + 1}`,
            roundId,
            status: 'pending',
            createdAt: new Date().toISOString(),
            person1: m1,
            person2: m2,
            person3: m3 ?? null,
            icebreakers: ['What was your first web3 experience?'],
          }
        })

        const pairedIds = new Set<number>()
        for (const p of demoPairs) {
          pairedIds.add(p.person1.id)
          pairedIds.add(p.person2.id)
          if (p.person3) pairedIds.add(p.person3.id)
        }

        const leftout = signups
          .filter((s) => !pairedIds.has(s.memberId))
          .map((s) => ({ id: s.memberId, name: s.name, department: s.department, email: s.email }))

        setRound((prev) => (prev ? { ...prev, status: 'paired', pairingDate: new Date().toISOString() } : null))
        setPairs(demoPairs)
        setLeftoutMembers(leftout)
        setDraftPairs([])
        toast.success(`Demo pairing committed. ${demoPairs.length} pairs created.`)
        return
      }

      const bodyPayload = custom && draftPairs.length > 0 ? { roundId, customPairs: draftPairs } : { roundId }

      const res = await fetch('/api/coffee-chats/run-pairing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      })

      const json = (await res.json()) as {
        ok?: boolean
        pairsCreated?: number
        memberCount?: number
        emailsSent?: number
        emailsFailed?: number
        error?: string
      }

      if (!res.ok || !json.ok) {
        toast.error(json.error ?? 'Pairing failed. Check server logs.')
        return
      }

      const emailSummary = json.emailsFailed
        ? `${json.emailsSent ?? 0} emails sent, ${json.emailsFailed} failed.`
        : `${json.emailsSent ?? 0} emails sent.`
      toast.success(`Paired into ${json.pairsCreated} pairs. ${emailSummary}`)
      setDraftPairs([])
      await loadRoundData()
    })
  }

  function handleReplaceMember() {
    if (!replaceTarget || !newReplacementMemberId) {
      toast.error('Please select a replacement member.')
      return
    }

    const newMemberIdNum = Number(newReplacementMemberId)
    const target = replaceTarget

    startTransition(async () => {
      if (isCoffeeChatsDemoClient()) {
        const replacement = allMembers.find((m) => m.id === newMemberIdNum)
        if (replacement) {
          setPairs((prev) =>
            prev.map((p) => {
              if (p.id !== target.pairId) return p
              return {
                ...p,
                [target.spot]: replacement,
              }
            }),
          )
          toast.success(`Demo: Replaced ${target.currentMember.name} with ${replacement.name}. Match email simulated.`)
        }
        setReplaceTarget(null)
        setNewReplacementMemberId('')
        return
      }

      const res = await fetch(`/api/coffee-chats/rounds/${roundId}/replace-member`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairId: target.pairId,
          spot: target.spot,
          newMemberId: newMemberIdNum,
        }),
      })

      const json = (await res.json()) as { ok?: boolean; message?: string; error?: string }

      if (!res.ok || !json.ok) {
        toast.error(json.error ?? 'Failed to replace member.')
        return
      }

      toast.success(json.message ?? 'Member replaced and match email sent.')
      setReplaceTarget(null)
      setNewReplacementMemberId('')
      await loadRoundData()
    })
  }

  return {
    loading,
    isPending,
    round,
    signups,
    pairs,
    leftoutMembers,
    allMembers,
    draftPairs,
    setDraftPairs,
    selectedPerson1,
    setSelectedPerson1,
    selectedPerson2,
    setSelectedPerson2,
    selectedPerson3,
    setSelectedPerson3,
    showPerson3,
    setShowPerson3,
    replaceTarget,
    setReplaceTarget,
    newReplacementMemberId,
    setNewReplacementMemberId,
    availableSignupsForDraft,
    draftLeftoutSignups,
    handleAddDraftPair,
    handleRemoveDraftPair,
    handleAutoDraftPairs,
    handleCommitPairing,
    handleReplaceMember,
  }
}
