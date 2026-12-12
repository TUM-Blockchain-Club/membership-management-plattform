// Default screening rubric (plan section 9). Each criterion is scored 1–4 against written anchors,
// plus an overall recommendation. The keys are stored in `recruiting_reviews.scores` and checked by
// `recruiting_submit_review`; changing them needs a migration.
import type { RecruitingRecommendation } from './constants'

export type RubricScore = 1 | 2 | 3 | 4

export type RubricCriterion = {
  key: string
  label: string
  question: string
  /** Anchors for scores 1, 2, 3 and 4. */
  anchors: Record<RubricScore, string>
}

export const RUBRIC_SCORE_MIN = 1
export const RUBRIC_SCORE_MAX = 4

export const RECRUITING_RUBRIC: readonly RubricCriterion[] = [
  {
    key: 'motivation',
    label: 'Motivation and commitment',
    question: 'Do they clearly want to be in the club and can they give it real time?',
    anchors: {
      1: 'Generic or copy-paste answers; little time available or unclear why they apply.',
      2: 'Some interest, but vague reasons or limited time (under about 5 hours a week).',
      3: 'Clear, personal reasons for joining and a realistic time commitment.',
      4: 'Specific, convincing reasons tied to the club, plenty of time and onboarding availability.',
    },
  },
  {
    key: 'blockchain',
    label: 'Connection to blockchain',
    question: 'How deep is their interest in or experience with blockchain and Web3?',
    anchors: {
      1: 'No visible connection or only buzzwords.',
      2: 'Curious and has read about it, but no hands-on experience.',
      3: 'Has used, studied or built something with blockchain (course, side project, job).',
      4: 'Substantial experience or a clear, well-argued view of the space.',
    },
  },
  {
    key: 'proof_of_work',
    label: 'Proof of work',
    question: 'What have they actually done: projects, hackathons, GitHub, CV?',
    anchors: {
      1: 'Nothing concrete to point to.',
      2: 'Small or coursework-only projects with little detail.',
      3: 'At least one concrete project, hackathon or role they explain well.',
      4: 'Several strong results (shipped projects, prizes, impactful roles) with evidence.',
    },
  },
  {
    key: 'initiative',
    label: 'Initiative and what makes them stand out',
    question: 'Do they start things on their own and bring something unusual?',
    anchors: {
      1: 'Nothing beyond what was required.',
      2: 'Some initiative, but typical for a student at their stage.',
      3: 'Clear examples of starting or leading something themselves.',
      4: 'Exceptional initiative or a background that would clearly add something new to the club.',
    },
  },
  {
    key: 'department_fit',
    label: 'Department fit',
    question: 'Do their skills and interests match the departments they rated highest?',
    anchors: {
      1: 'No visible link between their profile and their top departments.',
      2: 'Weak link; they would need a lot of guidance.',
      3: 'Good fit for at least one of their top departments.',
      4: 'Obvious fit; they could contribute to a department from day one.',
    },
  },
] as const

export const RUBRIC_KEYS = RECRUITING_RUBRIC.map((criterion) => criterion.key)

export const RECOMMENDATION_LABELS: Record<RecruitingRecommendation, string> = {
  strong_no: 'Strong No',
  no: 'No',
  yes: 'Yes',
  strong_yes: 'Strong Yes',
}

export type RubricScores = Record<string, number>

/** True when `scores` has exactly the rubric keys with integer scores 1–4 (same rule as the RPC). */
export function isCompleteRubricScores(scores: unknown): scores is RubricScores {
  if (!scores || typeof scores !== 'object' || Array.isArray(scores)) return false
  const entries = Object.entries(scores as Record<string, unknown>)
  if (entries.length !== RUBRIC_KEYS.length) return false
  return entries.every(
    ([key, value]) =>
      RUBRIC_KEYS.includes(key) &&
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= RUBRIC_SCORE_MIN &&
      value <= RUBRIC_SCORE_MAX,
  )
}

/** Mean of one review's criteria scores, or null when incomplete. */
export function reviewAverage(scores: unknown): number | null {
  if (!isCompleteRubricScores(scores)) return null
  const values = Object.values(scores)
  return values.reduce((sum, value) => sum + value, 0) / values.length
}
