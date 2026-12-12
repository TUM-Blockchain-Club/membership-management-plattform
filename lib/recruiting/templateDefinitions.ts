// The seven email templates (plan 10.3): what triggers them and which variables they use.
// Defaults are seeded by supabase/recruiting.sql; `recruiting_update_template` enforces
// `requiredVariables` too.
import type { RecruitingTemplateKey } from './constants'
import { RECRUITING_TEMPLATE_KEYS } from './constants'

export const RECRUITING_TEMPLATE_VARIABLES = [
  'first_name',
  'full_name',
  'cycle_name',
  'sender_name',
  'sender_role',
  'booking_link',
  'withdraw_link',
  'follow_up_number',
] as const
export type RecruitingTemplateVariable = (typeof RECRUITING_TEMPLATE_VARIABLES)[number]

export const RECRUITING_TEMPLATE_VARIABLE_LABELS: Record<RecruitingTemplateVariable, string> = {
  first_name: "Applicant's first name",
  full_name: "Applicant's full name",
  cycle_name: 'Semester name',
  sender_name: 'Sending board member',
  sender_role: "Sender's department or role",
  booking_link: "Sender's interview booking link",
  withdraw_link: 'Link to withdraw the application',
  follow_up_number: 'Follow-up number (1 or 2)',
}

export type RecruitingTemplateDefinition = {
  key: RecruitingTemplateKey
  label: string
  sentWhen: string
  requiredVariables: readonly RecruitingTemplateVariable[]
  /** Variables that have a value when this template is sent. */
  availableVariables: readonly RecruitingTemplateVariable[]
}

const APPLICANT = ['first_name', 'full_name', 'cycle_name'] as const
const SENDER = ['sender_name', 'sender_role', 'booking_link'] as const

export const RECRUITING_TEMPLATE_DEFINITIONS: Record<RecruitingTemplateKey, RecruitingTemplateDefinition> = {
  application_received: {
    key: 'application_received',
    label: 'Application received',
    sentWhen: 'Right after a website submission.',
    requiredVariables: ['withdraw_link'],
    availableVariables: [...APPLICANT, 'withdraw_link'],
  },
  interview_invite: {
    key: 'interview_invite',
    label: 'Interview invite',
    sentWhen: 'When a board member invites the applicant to an interview.',
    requiredVariables: ['booking_link'],
    availableVariables: [...APPLICANT, ...SENDER],
  },
  interview_invite_follow_up: {
    key: 'interview_invite_follow_up',
    label: 'Interview invite follow-up',
    sentWhen: '4 and 8 days after an unanswered interview invite.',
    requiredVariables: ['booking_link'],
    availableVariables: [...APPLICANT, ...SENDER, 'follow_up_number'],
  },
  acceptance: {
    key: 'acceptance',
    label: 'Acceptance',
    sentWhen: 'When a board member accepts the applicant.',
    requiredVariables: [],
    availableVariables: [...APPLICANT, ...SENDER],
  },
  acceptance_follow_up: {
    key: 'acceptance_follow_up',
    label: 'Acceptance follow-up',
    sentWhen: '4 and 8 days after an unanswered acceptance.',
    requiredVariables: [],
    availableVariables: [...APPLICANT, ...SENDER, 'follow_up_number'],
  },
  rejection: {
    key: 'rejection',
    label: 'Rejection',
    sentWhen: 'When a board member rejects the applicant.',
    requiredVariables: [],
    availableVariables: [...APPLICANT, ...SENDER],
  },
  withdrawal_confirmed: {
    key: 'withdrawal_confirmed',
    label: 'Withdrawal confirmed',
    sentWhen: 'After the applicant withdraws with the link from the confirmation email.',
    requiredVariables: [],
    availableVariables: [...APPLICANT],
  },
}

export const RECRUITING_TEMPLATE_LIST = RECRUITING_TEMPLATE_KEYS.map((key) => RECRUITING_TEMPLATE_DEFINITIONS[key])

/** Sample values for previews on the Templates page and in tests. Clearly fake. */
export const RECRUITING_SAMPLE_VARIABLES: Record<RecruitingTemplateVariable, string> = {
  first_name: 'Alex',
  full_name: 'Alex Example',
  cycle_name: 'Summer semester 2027',
  sender_name: 'Sam Sample',
  sender_role: 'IT & Development',
  booking_link: 'https://cal.example.invalid/sam/30min',
  withdraw_link: 'https://www.tum-blockchain.com/membership/withdraw?token=sample',
  follow_up_number: '1',
}

const VARIABLE_PATTERN = /\{\{\s*([a-z_]+)\s*\}\}/g

/** Variable names used in a template text (`{{ name }}` with optional spaces). */
export function findTemplateVariables(text: string): string[] {
  return [...new Set([...text.matchAll(VARIABLE_PATTERN)].map((match) => match[1]))]
}

/** Required variables missing from subject + body (same rule as `recruiting_update_template`). */
export function findMissingRequiredVariables(key: RecruitingTemplateKey, subject: string, bodyMd: string): RecruitingTemplateVariable[] {
  const used = new Set(findTemplateVariables(`${subject}\n${bodyMd}`))
  return RECRUITING_TEMPLATE_DEFINITIONS[key].requiredVariables.filter((variable) => !used.has(variable))
}

/** Variables used in the text that this template never fills (shown as a warning). */
export function findUnknownVariables(key: RecruitingTemplateKey, subject: string, bodyMd: string): string[] {
  const available = new Set<string>(RECRUITING_TEMPLATE_DEFINITIONS[key].availableVariables)
  return findTemplateVariables(`${subject}\n${bodyMd}`).filter((variable) => !available.has(variable))
}
