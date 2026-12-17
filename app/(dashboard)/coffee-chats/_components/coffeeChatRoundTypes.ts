

export interface MemberInfo {
  id: number
  name: string
  department: string | null
  email: string | null
  interests?: string[]
  active?: boolean
  role?: string | null
}

export interface SignupItem {
  id: string
  memberId: number
  signedUpAt: string
  name: string
  department: string | null
  email: string | null
  interests: string[]
}

export interface PairItem {
  id: string
  roundId: string
  status: string
  createdAt: string
  person1: MemberInfo
  person2: MemberInfo
  person3: MemberInfo | null
  icebreakers: string[]
}

export interface RoundDetails {
  id: string
  month: string
  status: string
  signupDeadline: string | null
  meetDeadline: string | null
  createdAt: string
  pairingDate: string | null
}

export interface DraftPair {
  id: string
  person1Id: number
  person2Id: number
  person3Id?: number | null
}
