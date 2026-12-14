// Shared recruiting constants. Pure values only; safe to import from client and server code.
// The SQL in `supabase/recruiting.sql` repeats several of these lists; tests keep them in sync.

/** Departments in the order the application form shows them. Exact strings. */
export const RECRUITING_DEPARTMENTS = [
  'Marketing',
  'Legal & Finance',
  'Industry',
  'IT & Development',
  'Web3 Talents',
  'External Affairs',
  'Research',
] as const
export type RecruitingDepartment = (typeof RECRUITING_DEPARTMENTS)[number]

/**
 * Departments as the member side spells them (`members_main."Department"`, `cms_departments`).
 * `final_department` of an accepted application uses this list (board decision 2026-12-14), so the
 * form's "External Affairs" becomes "External Relations" there. Same order as the form.
 */
export const RECRUITING_FINAL_DEPARTMENTS = [
  'Marketing',
  'Legal & Finance',
  'Industry',
  'IT & Development',
  'Web3 Talents',
  'External Relations',
  'Research',
] as const
export type RecruitingFinalDepartment = (typeof RECRUITING_FINAL_DEPARTMENTS)[number]

/** Form department → member-side department (the value stored in `final_department`). */
export function toFinalDepartment(department: RecruitingDepartment): RecruitingFinalDepartment {
  return RECRUITING_FINAL_DEPARTMENTS[RECRUITING_DEPARTMENTS.indexOf(department)]
}

/** Cycle ids are slugs such as `wise-2026-27` or `sose-2027`. */
export const RECRUITING_CYCLE_ID_PATTERN = /^(wise|sose)-[0-9]{4}(-[0-9]{2})?$/

export const RECRUITING_STAGES = ['applied', 'invited', 'scheduled', 'interviewed'] as const
export type RecruitingStage = (typeof RECRUITING_STAGES)[number]

export const RECRUITING_OUTCOMES = ['accepted', 'rejected', 'withdrawn'] as const
export type RecruitingOutcome = (typeof RECRUITING_OUTCOMES)[number]

export const RECRUITING_SOURCES = ['website', 'manual', 'import'] as const
export type RecruitingSource = (typeof RECRUITING_SOURCES)[number]

export const RECRUITING_CV_STATUSES = ['pending_check', 'ok', 'invalid', 'missing'] as const
export type RecruitingCvStatus = (typeof RECRUITING_CV_STATUSES)[number]

export const RECRUITING_CYCLE_PHASES = ['upcoming', 'open', 'screening', 'closed'] as const
export type RecruitingCyclePhase = (typeof RECRUITING_CYCLE_PHASES)[number]

export const RECRUITING_TEMPLATE_KEYS = [
  'application_received',
  'interview_invite',
  'interview_invite_follow_up',
  'acceptance',
  'acceptance_follow_up',
  'rejection',
  'withdrawal_confirmed',
] as const
export type RecruitingTemplateKey = (typeof RECRUITING_TEMPLATE_KEYS)[number]

export const RECRUITING_MESSAGE_STATES = ['queued', 'sending', 'sent', 'failed', 'received'] as const
export type RecruitingMessageState = (typeof RECRUITING_MESSAGE_STATES)[number]

export const RECRUITING_RECOMMENDATIONS = ['strong_no', 'no', 'yes', 'strong_yes'] as const
export type RecruitingRecommendation = (typeof RECRUITING_RECOMMENDATIONS)[number]

export const RECRUITING_CAPABILITIES = ['access', 'edit_templates', 'create_cycles', 'manage_cycles'] as const
export type RecruitingCapability = (typeof RECRUITING_CAPABILITIES)[number]

/** Every application needs this many submitted reviews (plan section 9). */
export const RECRUITING_REQUIRED_REVIEWS = 2

export const RECRUITING_LIMITS = {
  /** CV upload size in bytes (also the storage bucket limit). */
  cvMaxBytes: 5 * 1024 * 1024,
  cvMimeType: 'application/pdf',
  cvBucket: 'recruiting-cvs',
  /** Website uploads land here before the cv-check job moves them. */
  cvIncomingFolder: 'incoming',
  bookingUrlMaxLength: 500,
  noteMaxLength: 5000,
  reviewCommentMaxLength: 2000,
  rejectionReasonMaxLength: 2000,
  templateSubjectMaxLength: 200,
  templateBodyMaxLength: 20000,
  savedViewNameMaxLength: 60,
  /** Submission throttle: at most this many attempts per fingerprint per window. */
  submissionAttemptsPerWindow: 5,
  submissionWindowMinutes: 10,
  /** Outbox: after this many attempts a message is marked failed. */
  messageMaxAttempts: 8,
} as const

/** Follow-up rules (plan 10.4): after 4 and 8 days, then unresponsive 4 days after the second. */
export const RECRUITING_FOLLOW_UP_DAYS = 4
export const RECRUITING_MAX_FOLLOW_UPS = 2

/** Days-waiting tone thresholds (plan 8.5). */
export const RECRUITING_WAITING_AMBER_DAYS = 3
export const RECRUITING_WAITING_RED_DAYS = 7

export const RECRUITING_STORAGE_BUCKET = RECRUITING_LIMITS.cvBucket

/** Partition table name for a cycle id, as created by the database. */
export function recruitingPartitionName(cycleId: string): string {
  return `recruiting_applications_${cycleId.replace(/-/g, '_')}`
}

export function isRecruitingCycleId(value: unknown): value is string {
  return typeof value === 'string' && RECRUITING_CYCLE_ID_PATTERN.test(value)
}
