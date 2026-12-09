export type JoinerRowState =
  | 'ready'
  | 'unfinished'
  | 'done'
  | 'already_member'
  | 'needs_decision'
  | 'cannot_be_used'
  | 'replaced'

export type JoinerSocials = {
  linkedin?: string
  github?: string
  telegram?: string
  discord?: string
  instagram?: string
  twitter?: string
}

export type ParsedJoinerRow = {
  rowNumber: number
  submissionId: string
  submittedAt: string
  firstName: string
  lastName: string
  fullName: string
  privateEmail: string
  universityEmail: string
  department: string
  phone: string
  university: string
  degree: string
  merchSize: string
  socials: JoinerSocials
  validationErrors: string[]
  replacedByRow?: number
}

export type JoinerRowOverride = {
  clubEmail?: string
  privateEmail?: string
  department?: string
  confirmDifferentPerson?: boolean
}

export type JoinerManualTask = {
  platform: string
  target: string
  reason: string
  memberName?: string
}

export type JoinerStepSummary = {
  dbEntry: 'pending' | 'done'
  googleAccount: 'pending' | 'done' | 'collision'
  email: 'pending' | 'sent' | 'failed'
  access: 'pending' | 'done' | 'partial'
}

export type JoinerDecisionReason =
  | 'address_taken'
  | 'address_required'
  | 'name_collision'

export type JoinerPreviewRow = {
  rowNumber: number
  submissionId: string
  submittedAt: string
  firstName: string
  lastName: string
  fullName: string
  privateEmail: string
  universityEmail: string
  department: string
  phone: string
  university: string
  degree: string
  merchSize: string
  socials: JoinerSocials
  state: JoinerRowState
  selectable: boolean
  selectedByDefault: boolean
  clubEmail: string | null
  suggestedClubEmail?: string | null
  decisionReason?: JoinerDecisionReason | null
  stateReason?: string | null
  validationErrors: string[]
  replacedByRow?: number
  memberId?: number | null
  logSubmissionId?: string | null
  steps: JoinerStepSummary
  plannedGoogleGroups: string[]
  plannedTally: boolean
  plannedManualTasks: JoinerManualTask[]
  canResendPassword: boolean
  canEditClubEmail: boolean
  canEditPrivateEmail: boolean
  canEditDepartment: boolean
}

export type JoinerPreviewResponse = {
  semesterJoined: string
  domain: string
  rows: JoinerPreviewRow[]
  counts: Record<JoinerRowState, number>
}

export type JoinerProcessRequest = {
  csv: string
  submissionId: string
  semesterJoined: string
  override?: JoinerRowOverride
}

export type JoinerProcessResult = {
  submissionId: string
  logSubmissionId?: string | null
  memberId: number | null
  fullName: string
  clubEmail: string | null
  state: JoinerRowState
  steps: JoinerStepSummary
  googleGroupsAdded: string[]
  tallyInvited: boolean
  manualTasks: JoinerManualTask[]
  canResendPassword: boolean
  error?: string
  message?: string
}

export type JoinerResendPasswordRequest = {
  submissionId: string
  privateEmail?: string
}

export type JoinerResendPasswordResult = {
  submissionId: string
  memberId: number
  clubEmail: string
  privateEmail: string
  emailSent: boolean
  error?: string
}
