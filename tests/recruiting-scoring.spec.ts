import { expect, test } from '@playwright/test'

import {
  formatExternalLinkLabel,
  formatRecruitingDeadline,
  normalizeDepartmentName,
  normalizeDepartmentRatings,
  RECRUITING_REQUIRED_REVIEWS,
  topDepartments,
} from '../lib/recruiting/constants'
import {
  clearReviewDraft,
  loadReviewDraft,
  reviewDraftKey,
  saveReviewDraft,
} from '../app/dashboard/tabs/recruiting/screening/reviewClient'
import { reviewAverage, RUBRIC_KEYS } from '../lib/recruiting/rubric'
import {
  buildReviewQueue,
  compareReviewQueue,
  DEFAULT_RUBRIC_WEIGHTS,
  formatScore,
  hasEnoughReviews,
  isRecommendationSplit,
  RECRUITING_DISCUSS_SPREAD,
  reviewCoverageLabel,
  reviewScore,
  reviewsNeeded,
  standardDeviation,
  summarizeCoverage,
  summarizeReviews,
  tallyRecommendations,
  type ReviewForScoring,
} from '../lib/recruiting/scoring'

const scores = (...values: number[]) => Object.fromEntries(RUBRIC_KEYS.map((key, index) => [key, values[index] ?? values[0]]))
const submitted = (values: number[], recommendation: ReviewForScoring['recommendation']): ReviewForScoring => ({
  state: 'submitted', scores: scores(...values), recommendation,
})
const skipped: ReviewForScoring = { state: 'skipped', scores: {}, recommendation: null }

test('a review score is the mean of the five criteria and matches rubric.ts', () => {
  expect(reviewScore(scores(1, 2, 3, 4, 4))).toBeCloseTo(2.8)
  expect(reviewScore(scores(1, 2, 3, 4, 4))).toBe(reviewAverage(scores(1, 2, 3, 4, 4)))
  expect(Object.keys(DEFAULT_RUBRIC_WEIGHTS)).toEqual(RUBRIC_KEYS)
})

test('weights change the review score; incomplete or invalid rubrics have none', () => {
  const weights = { ...DEFAULT_RUBRIC_WEIGHTS, motivation: 3 }
  // (4*3 + 1 + 1 + 1 + 1) / 7
  expect(reviewScore(scores(4, 1, 1, 1, 1), weights)).toBeCloseTo(16 / 7)
  expect(reviewScore({ motivation: 4 })).toBeNull()
  expect(reviewScore({ ...scores(3), motivation: 5 })).toBeNull()
  expect(reviewScore({ ...scores(3), extra: 2 })).toBeNull()
  expect(reviewScore(null)).toBeNull()
})

test('the aggregate has mean, spread, min/max, per-criterion means and a tally', () => {
  const aggregate = summarizeReviews([submitted([2], 'no'), submitted([3], 'yes'), skipped])
  expect(aggregate.submittedCount).toBe(2)
  expect(aggregate.skippedCount).toBe(1)
  expect(aggregate.mean).toBe(2.5)
  expect(aggregate.spread).toBe(0.5)
  expect([aggregate.min, aggregate.max]).toEqual([2, 3])
  expect(aggregate.criterionMeans.motivation).toBe(2.5)
  expect(aggregate.tally).toEqual({ strong_no: 0, no: 1, yes: 1, strong_yes: 0 })
})

test('no reviews or only skips give empty numbers and no discussion', () => {
  for (const reviews of [[], [skipped]]) {
    const aggregate = summarizeReviews(reviews)
    expect(aggregate.mean).toBeNull()
    expect(aggregate.spread).toBeNull()
    expect(aggregate.needsDiscussion).toBe(false)
    expect(aggregate.criterionMeans.blockchain).toBeNull()
  }
  expect(summarizeReviews([submitted([4], 'strong_yes')]).spread).toBe(0)
})

test('needsDiscussion triggers on a yes/no split', () => {
  const split = summarizeReviews([submitted([3], 'yes'), submitted([3, 3, 3, 3, 2], 'no')])
  expect(split.spread).toBeLessThan(RECRUITING_DISCUSS_SPREAD)
  expect(split.recommendationSplit).toBe(true)
  expect(split.needsDiscussion).toBe(true)
  expect(split.discussionReasons).toEqual(['recommendation_split'])

  const sameSide = summarizeReviews([submitted([3], 'yes'), submitted([4], 'strong_yes')])
  expect(sameSide.needsDiscussion).toBe(false)
})

test('needsDiscussion triggers when the spread reaches the threshold, inclusively', () => {
  // 2.0 and 3.2 → spread exactly 0.6; 2.0 and 3.0 → 0.5
  const atThreshold = summarizeReviews([submitted([2], 'no'), submitted([4, 4, 3, 3, 2], 'no')])
  expect(atThreshold.spread).toBeCloseTo(0.6)
  expect(atThreshold.discussionReasons).toEqual(['spread'])
  const below = summarizeReviews([submitted([2], 'no'), submitted([3, 3, 3, 3, 3], 'no')])
  expect(below.needsDiscussion).toBe(false)
  // A custom threshold
  expect(summarizeReviews([submitted([2], 'no'), submitted([3], 'no')], { spreadThreshold: 0.5 }).needsDiscussion).toBe(true)
})

test('AI reviews and incomplete submitted rubrics are ignored', () => {
  const aggregate = summarizeReviews([
    submitted([4], 'strong_yes'),
    { ...submitted([1], 'strong_no'), kind: 'ai' },
    { state: 'submitted', scores: { motivation: 1 }, recommendation: 'strong_no' },
  ])
  expect(aggregate.submittedCount).toBe(1)
  expect(aggregate.needsDiscussion).toBe(false)
})

test('tally and split helpers', () => {
  expect(tallyRecommendations(['yes', 'yes', null, 'strong_no'])).toEqual({ strong_no: 1, no: 0, yes: 2, strong_yes: 0 })
  expect(isRecommendationSplit({ strong_no: 0, no: 0, yes: 2, strong_yes: 1 })).toBe(false)
  expect(isRecommendationSplit({ strong_no: 1, no: 0, yes: 0, strong_yes: 1 })).toBe(true)
  expect(standardDeviation([1, 3])).toBe(1)
  expect(standardDeviation([])).toBeNull()
})

test('coverage helpers count only submitted reviews of active applications', () => {
  expect(RECRUITING_REQUIRED_REVIEWS).toBe(2)
  expect([0, 1, 2, 3].map((count) => reviewsNeeded(count))).toEqual([2, 1, 0, 0])
  expect(hasEnoughReviews(2)).toBe(true)
  expect(hasEnoughReviews(1)).toBe(false)
  expect(reviewCoverageLabel(1)).toBe('1/2')
  expect(reviewCoverageLabel(3)).toBe('3/2')
  const coverage = summarizeCoverage([
    { review_count: 0, outcome: null },
    { review_count: 1, outcome: null },
    { review_count: 2, outcome: null },
    { review_count: 3, outcome: null },
    { review_count: 0, outcome: 'rejected' },
  ])
  expect(coverage).toEqual({ active: 4, needingReviews: 2, byCount: [1, 1, 2], missingReviews: 3 })
})

test('the queue holds unreviewed active applications, fewest reviews first, then oldest', () => {
  const item = (id: string, review_count: number, submitted_at: string, extra: Partial<Parameters<typeof compareReviewQueue>[0]> = {}) => ({
    id, review_count, submitted_at, outcome: null, my_review_state: null, ...extra,
  })
  const queue = buildReviewQueue([
    item('a', 1, '2026-10-01T10:00:00Z'),
    item('b', 0, '2026-10-05T10:00:00Z'),
    item('c', 0, '2026-10-02T10:00:00Z'),
    item('d', 0, '2026-10-01T10:00:00Z', { my_review_state: 'submitted' }),
    item('e', 0, '2026-10-01T10:00:00Z', { my_review_state: 'skipped' }),
    item('f', 0, '2026-10-01T10:00:00Z', { outcome: 'withdrawn' }),
    item('g', 3, '2026-09-01T10:00:00Z'),
    item('h', 0, '2026-10-02T10:00:00Z'),
  ])
  expect(queue.map((entry) => entry.id)).toEqual(['c', 'h', 'b', 'a', 'g'])
})

test('scores format with one decimal and a dash for missing values', () => {
  expect(formatScore(2.75)).toBe('2.8')
  expect(formatScore(3)).toBe('3.0')
  expect(formatScore(null)).toBe('–')
})

test('review draft helpers store, hydrate, isolate, and clear safely', () => {
  const store = new Map<string, string>()
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
    removeItem: (key: string) => { store.delete(key) },
  }
  const previousWindow = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = { localStorage: mockStorage }
  try {
    expect(reviewDraftKey('sose-2026', 'app-1', 42)).toBe('recruiting:review-draft:v1:sose-2026:app-1:42')
    expect(loadReviewDraft('sose-2026', 'app-1', 42)).toBeNull()

    const saved = saveReviewDraft('sose-2026', 'app-1', 42, {
      scores: { motivation: 4, blockchain: 3 },
      recommendation: 'yes',
      comment: 'Strong technical background',
    })
    expect(saved).toBe(true)

    const loaded = loadReviewDraft('sose-2026', 'app-1', 42)
    expect(loaded?.scores).toEqual({ motivation: 4, blockchain: 3 })
    expect(loaded?.recommendation).toBe('yes')
    expect(loaded?.comment).toBe('Strong technical background')

    // Isolated by applicant
    expect(loadReviewDraft('sose-2026', 'app-2', 42)).toBeNull()

    // Clearing one applicant does not affect another
    saveReviewDraft('sose-2026', 'app-2', 42, { scores: { initiative: 2 }, recommendation: null, comment: '' })
    clearReviewDraft('sose-2026', 'app-1', 42)
    expect(loadReviewDraft('sose-2026', 'app-1', 42)).toBeNull()
    expect(loadReviewDraft('sose-2026', 'app-2', 42)?.scores).toEqual({ initiative: 2 })

    // Handles storage errors gracefully
    ;(globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: () => { throw new Error('blocked') },
        setItem: () => { throw new Error('quota') },
        removeItem: () => { throw new Error('blocked') },
      },
    }
    expect(saveReviewDraft('sose-2026', 'app-1', 42, { scores: { motivation: 3 }, recommendation: null, comment: '' })).toBe(false)
    expect(loadReviewDraft('sose-2026', 'app-1', 42)).toBeNull()
    expect(() => clearReviewDraft('sose-2026', 'app-1', 42)).not.toThrow()
  } finally {
    if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = previousWindow
  }
})

test('department normalization, top ties, external link labels, and deadline formatting', () => {
  expect(normalizeDepartmentName('External Affairs')).toBe('External Relations')
  expect(normalizeDepartmentRatings({ 'External Affairs': 5, Research: 4 })).toEqual({
    'External Relations': 5,
    Research: 4,
  })
  expect(topDepartments({ 'External Affairs': 5, Research: 5, Industry: 3 })).toEqual([
    'External Relations',
    'Research',
  ])
  expect(formatExternalLinkLabel('https://linkedin.com/in/alice', 'linkedin.com', 'LinkedIn')).toMatchObject({
    label: 'LinkedIn',
    isExpectedHost: true,
  })
  expect(formatExternalLinkLabel('https://example.org/alice', 'github.com', 'GitHub')).toMatchObject({
    label: 'example.org',
    isExpectedHost: false,
  })
  const deadline = formatRecruitingDeadline('2026-10-15T21:59:00.000Z', new Date('2026-10-12T10:00:00.000Z'))
  expect(deadline).toEqual({ relative: 'in 3 days', isPast: false, days: 3 })
})
