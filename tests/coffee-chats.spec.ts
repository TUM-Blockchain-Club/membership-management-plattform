import { expect, test } from '@playwright/test'

import {
  buildMeetingUpdate,
  demoMatch,
  getAdditionalCoffeeChatRound,
  canShowCoffeeChatAdmin,
  dateToCalendarDate,
  escapeEmailHtml,
  filterKnownMembers,
  formatCoffeeChatDate,
  formatCoffeeChatMonth,
  getCoffeeChatProfileError,
  getCoffeeChatNextStep,
  getSignupError,
  isCoffeeChatProfileComplete,
  localDateTimeToUtcIso,
  localDateToUtcIso,
  MAX_SELFIE_BYTES,
  parseCoffeeChatSpots,
  runPairing,
  validateSelfieUpload,
} from '../lib/coffeeChats'
import { getDashboardTabForPathname, TAB_ROUTES } from '../app/(dashboard)/_shell/routes'
import { getQuestionsForPair } from '../lib/coffeeChatIcebreakers'

test('empty optional Coffee Chat spots are stored as an empty list', () => {
  expect(parseCoffeeChatSpots('')).toEqual([])
  expect(parseCoffeeChatSpots(' Lost Weekend, , Standl 20 ')).toEqual([
    'Lost Weekend',
    'Standl 20',
  ])
})

test('selfie upload rejects non-image bytes disguised as JPEG', () => {
  expect(() =>
    validateSelfieUpload(new Uint8Array([0x74, 0x65, 0x78, 0x74])),
  ).toThrow('The selected file is not a valid JPEG, PNG, or WebP image.')
})

test('selfie upload rejects files larger than five megabytes', () => {
  const bytes = new Uint8Array(MAX_SELFIE_BYTES + 1)
  bytes.set([0xff, 0xd8, 0xff])

  expect(() => validateSelfieUpload(bytes)).toThrow(
    'Selfies must be 5 MB or smaller.',
  )
})

test('signup rejects an open round after its deadline', () => {
  expect(
    getSignupError(
      { status: 'open', signupDeadline: '2026-07-28T11:59:59.000Z' },
      new Date('2026-07-28T12:00:00.000Z'),
    ),
  ).toBe('The signup deadline for this round has passed.')
})

test('admin deadlines are converted from local Munich time to UTC', () => {
  const previousTimezone = process.env.TZ
  process.env.TZ = 'Europe/Berlin'

  try {
    expect(localDateTimeToUtcIso('2026-07-28T18:00')).toBe('2026-07-28T16:00:00.000Z')
  } finally {
    if (previousTimezone) process.env.TZ = previousTimezone
    else delete process.env.TZ
  }
})

test('admin deadlines respect Munich winter time', () => {
  const previousTimezone = process.env.TZ
  process.env.TZ = 'Europe/Berlin'

  try {
    expect(localDateTimeToUtcIso('2026-12-15T18:00')).toBe('2026-12-15T17:00:00.000Z')
  } finally {
    if (previousTimezone) process.env.TZ = previousTimezone
    else delete process.env.TZ
  }
})

test('admin deadlines before 02:00 stay on the correct UTC calendar day', () => {
  const previousTimezone = process.env.TZ
  process.env.TZ = 'Europe/Berlin'

  try {
    expect(localDateTimeToUtcIso('2026-07-28T01:30')).toBe('2026-07-27T23:30:00.000Z')
  } finally {
    if (previousTimezone) process.env.TZ = previousTimezone
    else delete process.env.TZ
  }
})

test('admin deadline dates default to local midnight', () => {
  const previousTimezone = process.env.TZ
  process.env.TZ = 'Europe/Berlin'

  try {
    expect(localDateToUtcIso('2026-07-28')).toBe('2026-07-27T22:00:00.000Z')
  } finally {
    if (previousTimezone) process.env.TZ = previousTimezone
    else delete process.env.TZ
  }
})

test('admin deadline dates respect Munich winter midnight', () => {
  const previousTimezone = process.env.TZ
  process.env.TZ = 'Europe/Berlin'

  try {
    expect(localDateToUtcIso('2026-12-15')).toBe('2026-12-14T23:00:00.000Z')
  } finally {
    if (previousTimezone) process.env.TZ = previousTimezone
    else delete process.env.TZ
  }
})

test('meeting dates use the Munich calendar day instead of UTC', () => {
  expect(dateToCalendarDate(new Date('2026-07-28T22:30:00.000Z'), 'Europe/Berlin')).toBe(
    '2026-07-29',
  )
})

test('pairing avoids an excluded pair when a valid complete matching exists', () => {
  const originalRandom = Math.random
  Math.random = () => 0.999

  try {
    const pairs = runPairing([
      { id: 1, interests: [], alreadyKnow: [4], priorPartners: [] },
      { id: 2, interests: [], alreadyKnow: [3], priorPartners: [] },
      { id: 3, interests: [], alreadyKnow: [2, 4], priorPartners: [] },
      { id: 4, interests: [], alreadyKnow: [1, 3], priorPartners: [] },
    ])

    expect(
      pairs.map(({ person1Id, person2Id }) => [person1Id, person2Id].sort()).sort(),
    ).not.toContainEqual([3, 4])
    expect(pairs.flatMap(({ person1Id, person2Id }) => [person1Id, person2Id]).sort()).toEqual([
      1, 2, 3, 4,
    ])
  } finally {
    Math.random = originalRandom
  }
})

test('odd pairing avoids exclusions when a compatible trio exists', () => {
  const originalRandom = Math.random
  Math.random = () => 0.999

  try {
    const groups = runPairing([
      { id: 3, interests: [], alreadyKnow: [0, 4], priorPartners: [] },
      { id: 1, interests: [], alreadyKnow: [0], priorPartners: [] },
      { id: 4, interests: [], alreadyKnow: [2, 3], priorPartners: [] },
      { id: 0, interests: [], alreadyKnow: [1, 3], priorPartners: [] },
      { id: 2, interests: [], alreadyKnow: [4], priorPartners: [] },
    ])
    const excluded = new Set(['0-1', '0-3', '2-4', '3-4'])

    for (const group of groups) {
      const ids = [group.person1Id, group.person2Id, group.person3Id].filter(
        (id): id is number => id !== undefined,
      )
      for (let left = 0; left < ids.length; left += 1) {
        for (let right = left + 1; right < ids.length; right += 1) {
          expect(excluded).not.toContain([ids[left], ids[right]].sort().join('-'))
        }
      }
    }
    expect(
      groups
        .flatMap((group) => [group.person1Id, group.person2Id, group.person3Id])
        .filter((id): id is number => id !== undefined)
        .sort(),
    ).toEqual([0, 1, 2, 3, 4])
  } finally {
    Math.random = originalRandom
  }
})

test('pairing creates three icebreakers from member interests', () => {
  const originalRandom = Math.random
  Math.random = () => 0

  try {
    expect(getQuestionsForPair(['Software Dev'], ['Travel'])).toEqual([
      'What is the most interesting technical problem you have worked on recently?',
      'What place have you visited that completely defied your expectations?',
      'How did you first hear about TBC and what made you join?',
    ])
  } finally {
    Math.random = originalRandom
  }
})

test('email HTML escapes member-controlled text', () => {
  expect(escapeEmailHtml('<img src=x onerror=alert(1)> & "quoted"')).toBe(
    '&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quoted&quot;',
  )
})

test('formatCoffeeChatMonth formats YYYY-MM correctly into month and year', () => {
  expect(formatCoffeeChatMonth('2026-09')).toBe('September 2026')
  expect(formatCoffeeChatMonth('2026-01')).toBe('January 2026')
  expect(formatCoffeeChatMonth('invalid')).toBe('invalid')
})

test('formatCoffeeChatDate formats ISO deadline into readable date', () => {
  expect(formatCoffeeChatDate('2026-09-29T22:00:00+00:00')).toBe('Wednesday, September 30, 2026')
  expect(formatCoffeeChatDate(null)).toBe('')
  expect(formatCoffeeChatDate(undefined)).toBe('')
})

test('known-member search matches names and departments case-insensitively', () => {
  const members = [
    { id: 1, name: 'Ada Lovelace', department: 'Research' },
    { id: 2, name: 'Grace Hopper', department: 'IT & Development' },
  ]

  expect(filterKnownMembers(members, 'research')).toEqual([members[0]])
  expect(filterKnownMembers(members, 'GRACE')).toEqual([members[1]])
})

test('Coffee Chat profiles require at least one interest', () => {
  expect(getCoffeeChatProfileError([])).toBe('Select at least one interest before saving.')
})

test('Coffee Chat profiles are complete only when active with an interest', () => {
  expect(isCoffeeChatProfileComplete(true, [])).toBe(false)
  expect(isCoffeeChatProfileComplete(true, ['Travel'])).toBe(true)
  expect(isCoffeeChatProfileComplete(false, ['Travel'])).toBe(false)
})

test('dashboard routing separates Coffee Chats administration from member pages', () => {
  expect(TAB_ROUTES['coffee-chats-admin']).toBe('/coffee-chats/admin')
  expect(getDashboardTabForPathname('/coffee-chats/admin')).toBe('coffee-chats-admin')
  expect(getDashboardTabForPathname('/coffee-chats/admin/rounds')).toBe('coffee-chats-admin')
  expect(getDashboardTabForPathname('/home')).toBe('home')
  expect(getDashboardTabForPathname('/coffee-chats')).toBe('coffee-chats')
  expect(getDashboardTabForPathname('/coffee-chats/setup')).toBe('coffee-chats')
  expect(getDashboardTabForPathname('/coffee-chats/gallery')).toBe('coffee-chats')
  expect(getDashboardTabForPathname('/coffee-chats/admin/rounds/round-123')).toBe('coffee-chats-admin')
})

test('normal member view hides Coffee Chat administration for board members', () => {
  expect(
    canShowCoffeeChatAdmin({
      forceMemberView: true,
      isBoardMember: true,
    }),
  ).toBe(false)
})

test('Coffee Chat administration is visible with effective admin access', () => {
  expect(
    canShowCoffeeChatAdmin({
      forceMemberView: false,
      isCoffeeChatAdmin: true,
      isBoardMember: false,
    }),
  ).toBe(true)
})

test('current round asks for matching preferences before signup', () => {
  expect(
    getCoffeeChatNextStep({
      hasMatch: false,
      isProfileComplete: false,
      isSignedUp: false,
      matchIsComplete: false,
      roundIsOpen: true,
    }),
  ).toEqual({
    kind: 'preferences',
    label: 'Set matching preferences',
    href: '/coffee-chats/setup',
  })
})

test('current round exposes exactly the next signup action for a ready member', () => {
  expect(
    getCoffeeChatNextStep({
      hasMatch: false,
      isProfileComplete: true,
      isSignedUp: false,
      matchIsComplete: false,
      roundIsOpen: true,
    }),
  ).toEqual({
    kind: 'join',
    label: 'Join this round',
    href: null,
  })
})

test('a completed previous match does not hide a newly open round', () => {
  expect(
    getCoffeeChatNextStep({
      hasMatch: true,
      isProfileComplete: true,
      isSignedUp: false,
      matchIsComplete: true,
      roundIsOpen: true,
    }),
  ).toEqual({
    kind: 'join',
    label: 'Join this round',
    href: null,
  })
})

test('Coffee Chat administration is visible for assigned coffee chat admins', () => {
  expect(
    canShowCoffeeChatAdmin({
      forceMemberView: false,
      isBoardMember: false,
      isCoffeeChatAdmin: true,
    }),
  ).toBe(true)
})

test('uploading a selfie alone does not complete the meeting', () => {
  expect(
    buildMeetingUpdate({
      intent: 'upload-selfie',
      signOffField: 'person1_signed_off',
      selfiePath: 'round/pair-selfie.webp',
      dateMet: null,
      highlightNote: null,
    }),
  ).toEqual({ selfie_path: 'round/pair-selfie.webp' })
})

test('completing a meeting explicitly records status and sign-off', () => {
  expect(
    buildMeetingUpdate({
      intent: 'complete-meeting',
      signOffField: 'person2_signed_off',
      selfiePath: 'round/selfie.jpg',
      dateMet: '2026-07-28',
      highlightNote: 'Talked about account abstraction.',
    }),
  ).toEqual({
    person2_signed_off: true,
    status: 'met',
    selfie_path: 'round/selfie.jpg',
    date_met: '2026-07-28',
    highlight_note: 'Talked about account abstraction.',
  })
})

 test('unfinished match retains a separate newer signup round, without duplicates for older or same rounds', () => {
  const match = { ...demoMatch, pair: { ...demoMatch.pair, status: 'pending' } }
  const openRound = { ...match.round, id: 'new-round', month: '2027-01', status: 'open' }
  const data = { firstName: 'Alex', isProfileComplete: true, isSignedUp: false, match, openRound }
  expect(getAdditionalCoffeeChatRound(data)).toEqual(openRound)
  expect(getAdditionalCoffeeChatRound({ ...data, isSignedUp: true })).toEqual(openRound)
  expect(getAdditionalCoffeeChatRound({ ...data, openRound: match.round })).toBeNull()
  expect(getAdditionalCoffeeChatRound({ ...data, openRound: { ...openRound, month: '2020-01' } })).toBeNull()
  expect(getAdditionalCoffeeChatRound({ ...data, match: null })).toBeNull()
  expect(getAdditionalCoffeeChatRound({ ...data, match: { ...match, pair: { ...match.pair, status: 'met' } } })).toBeNull()
})
