// Deterministic, synthetic recruiting data for tests and local development.
// Every name and address is fake (`@example.invalid`); nothing here comes from real applicants.
//
//   import { buildRecruitingFixture, fixtureToSql } from './tests/fixtures/recruiting.mjs'
//   const fixture = buildRecruitingFixture({ seed: 7, count: 48, cycleId: 'sose-2027' })
//   psql -f <(node -e "...console.log(fixtureToSql(fixture))")
//
// The cycle is inserted with automation disabled and no message is left `queued`, so loading the
// fixture never sends email.

const DEPARTMENTS = ['Marketing', 'Legal & Finance', 'Industry', 'IT & Development', 'Web3 Talents', 'External Relations', 'Research']
const RUBRIC_KEYS = ['motivation', 'blockchain', 'proof_of_work', 'initiative', 'department_fit']
const FIRST_NAMES = ['Alex', 'Robin', 'Sam', 'Kim', 'Jo', 'Charlie', 'Mika', 'Noa', 'Luca', 'Toni', 'Rene', 'Kai', 'Lou', 'Ari', 'Eli', 'Jules']
const LAST_NAMES = ['Example', 'Sample', 'Testmann', 'Placeholder', 'Fixture', 'Mockingbird', 'Dummy', 'Specimen', 'Prototype', 'Draft']
const SUBJECTS = ['Informatics', 'Management & Technology', 'Mathematics', 'Physics', 'Economics', 'Electrical Engineering', 'Law', 'Data Science']
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

/** Fake board/delegate members referenced by the fixture (ids far above real ones). */
export const FIXTURE_MEMBERS = [
  { id: 990001, Name: 'Pat Fixture', 'TBC Email': 'pat.fixture@example.invalid', Role: 'Board Member', Status: 'Active', Department: 'President', booking_url: 'https://cal.example.invalid/pat' },
  { id: 990002, Name: 'Vic Fixture', 'TBC Email': 'vic.fixture@example.invalid', Role: 'Board Member', Status: 'Active', Department: 'Vice President', booking_url: 'https://cal.example.invalid/vic' },
  { id: 990003, Name: 'Bo Fixture', 'TBC Email': 'bo.fixture@example.invalid', Role: 'Board Member', Status: 'Active', Department: 'IT & Development', booking_url: 'https://cal.example.invalid/bo' },
  { id: 990004, Name: 'Mo Fixture', 'TBC Email': 'mo.fixture@example.invalid', Role: 'Board Member', Status: 'Active', Department: 'Marketing', booking_url: 'https://cal.example.invalid/mo' },
  { id: 990005, Name: 'Dee Delegate', 'TBC Email': 'dee.delegate@example.invalid', Role: 'Core Member', Status: 'Active', Department: 'Research', booking_url: 'https://cal.example.invalid/dee' },
]

// Weighted pipeline states: [stage, outcome, weight].
const STATES = [
  ['applied', null, 6], ['applied', null, 4], ['invited', null, 3], ['scheduled', null, 3], ['interviewed', null, 2],
  ['interviewed', 'accepted', 4], ['applied', 'rejected', 2], ['interviewed', 'rejected', 1], ['invited', 'withdrawn', 1],
]

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeRandom(seed) {
  const next = mulberry32(seed)
  const int = (min, max) => min + Math.floor(next() * (max - min + 1))
  const pick = (list) => list[Math.floor(next() * list.length)]
  const chance = (p) => next() < p
  const uuid = () => {
    const hex = Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16))
    hex[12] = '4'
    hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
    const s = hex.join('')
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
  }
  const weighted = (items) => {
    const total = items.reduce((sum, item) => sum + item[item.length - 1], 0)
    let roll = next() * total
    for (const item of items) {
      roll -= item[item.length - 1]
      if (roll < 0) return item
    }
    return items[items.length - 1]
  }
  return { next, int, pick, chance, uuid, weighted }
}

const iso = (ms) => new Date(ms).toISOString()
const HOUR = 3600_000
const DAY = 24 * HOUR

/**
 * @param {{ seed?: number, count?: number, cycleId?: string, cycleName?: string,
 *   opensAt?: string, closesAt?: string, screeningDueAt?: string }} [options]
 */
export function buildRecruitingFixture(options = {}) {
  const { seed = 1, count = 40, cycleId = 'sose-2027' } = options
  const rnd = makeRandom(seed)
  const opensAt = Date.parse(options.opensAt ?? '2027-03-15T08:00:00Z')
  const closesAt = Date.parse(options.closesAt ?? '2027-04-15T21:59:00Z')
  const screeningDueAt = Date.parse(options.screeningDueAt ?? '2027-04-30T21:59:00Z')
  const cycle = {
    id: cycleId,
    name: options.cycleName ?? `Fixture semester ${cycleId}`,
    opens_at: iso(opensAt),
    closes_at: iso(closesAt),
    screening_due_at: iso(screeningDueAt),
    form_version: 1,
    automation_enabled: false,
    created_by: FIXTURE_MEMBERS[0].id,
  }
  const board = FIXTURE_MEMBERS.map((member) => member.id)
  const senders = FIXTURE_MEMBERS.filter((member) => member.booking_url).map((member) => member.id)
  const code = `${cycleId[0].toUpperCase()}${cycleId.slice(7, 9)}`
  const fixture = { cycle, members: FIXTURE_MEMBERS, applications: [], reviews: [], potentialMarks: [], notes: [], messages: [], events: [] }
  const usedReferences = new Set()

  for (let index = 0; index < count; index++) {
    const id = rnd.uuid()
    const first = rnd.pick(FIRST_NAMES)
    // Every eighth applicant reuses an earlier name to exercise the duplicate-name badge.
    const last = index % 8 === 7 && fixture.applications.length ? fixture.applications[0].full_name.split(' ')[1] : rnd.pick(LAST_NAMES)
    const fullName = index % 8 === 7 && fixture.applications.length ? fixture.applications[0].full_name : `${first} ${last}`
    const email = `${first}.${last}.${index + 1}@example.invalid`.toLowerCase()
    let reference
    do reference = `TBC-${code}-${Array.from({ length: 5 }, () => rnd.pick(REFERENCE_ALPHABET.split(''))).join('')}`
    while (usedReferences.has(reference))
    usedReferences.add(reference)

    const submittedAt = opensAt + rnd.int(0, Math.max(1, Math.floor((closesAt - opensAt) / HOUR) - 1)) * HOUR
    const inMunich = !rnd.chance(0.12)
    const university = rnd.pick(['TUM', 'TUM', 'TUM', 'LMU', 'Other'])
    const degree = rnd.pick(['Bachelor', 'Bachelor', 'Master', 'Master', 'PhD', 'Other'])
    const hackathon = rnd.chance(0.45)
    const ratings = Object.fromEntries(DEPARTMENTS.map((department) => [department, rnd.int(0, 5)]))
    const [stage, outcome] = rnd.weighted(STATES)
    const source = rnd.chance(0.85) ? 'website' : 'manual'
    const cvStatus = source === 'manual' && rnd.chance(0.5) ? 'missing' : rnd.pick(['ok', 'ok', 'ok', 'pending_check', 'invalid'])

    const app = {
      cycle_id: cycleId,
      id,
      reference,
      submitted_at: iso(submittedAt),
      source,
      added_by_member_id: source === 'manual' ? rnd.pick(board) : null,
      full_name: fullName,
      email,
      email_normalized: email,
      linkedin_url: `https://www.linkedin.com/in/fixture-${index + 1}`,
      github_url: rnd.chance(0.6) ? `https://github.com/fixture-${index + 1}` : null,
      in_munich: inMunich,
      motivation_remote: inMunich ? null : 'I will move to Munich for my exchange semester and can join in person most weeks.',
      university,
      university_other: university === 'Other' ? 'Example University of Applied Sciences' : null,
      subject: rnd.pick(SUBJECTS),
      degree,
      degree_other: degree === 'Other' ? 'Exchange programme' : null,
      semester: rnd.pick(['1', '2', '3', '4', '5', '6', '7', '8', '11+', 'not_enrolled']),
      hours_per_week: rnd.int(2, 20),
      hackathon_before: hackathon,
      onboarding_available: rnd.chance(0.8),
      privacy_consent_at: iso(submittedAt),
      answers: {
        blockchain_connection: `Synthetic answer ${index + 1}: I follow Ethereum research and built a small wallet demo.`,
        proud_projects: `Synthetic answer ${index + 1}: a course project that tracks lecture attendance on a testnet.`,
        stand_out: `Synthetic answer ${index + 1}: I organise a student meetup and enjoy explaining technical topics.`,
        ...(hackathon ? { hackathon_experience: `Synthetic answer ${index + 1}: 48 hours, a team of four, a DeFi dashboard.` } : {}),
        ...(rnd.chance(0.5) ? { own_initiative: `Synthetic answer ${index + 1}: started a reading group on zero-knowledge proofs.` } : {}),
      },
      department_ratings: ratings,
      cv_path: cvStatus === 'missing' ? null : cvStatus === 'pending_check' ? `incoming/${id}.pdf` : `${cycleId}/${id}.pdf`,
      cv_status: cvStatus,
      stage,
      outcome,
      outcome_at: null,
      outcome_by: null,
      final_department: null,
      rejection_reason: null,
      owner_member_id: null,
      co_interviewer_member_ids: [],
      interview_at: null,
      gmail_thread_id: null,
      last_outbound_at: null,
      last_inbound_at: null,
      follow_up_count: 0,
      next_follow_up_at: null,
      unresponsive_at: null,
      created_at: iso(submittedAt),
      updated_at: iso(submittedAt),
    }
    let clock = submittedAt
    const event = (type, actor, payload = {}) => {
      clock += rnd.int(2, 30) * HOUR
      fixture.events.push({ cycle_id: cycleId, application_id: id, actor_member_id: actor, type, payload, created_at: iso(clock) })
      return clock
    }
    const threadId = `fixture-thread-${index + 1}`
    const send = (templateKey, sender) => {
      const at = event('message_sent', sender, { template_key: templateKey })
      fixture.messages.push({
        id: rnd.uuid(), cycle_id: cycleId, application_id: id, direction: 'out', template_key: templateKey,
        variables: { first_name: first, full_name: fullName, cycle_name: cycle.name }, to_email: email,
        from_email: 'recruiting@example.invalid', subject: `[fixture] ${templateKey}`, body_html: '<p>Synthetic</p>',
        body_text: 'Synthetic', triggered_by_member_id: sender, state: 'sent', attempts: 1, next_attempt_at: iso(at),
        last_error: null, gmail_message_id: `fixture-msg-${rnd.uuid()}`, gmail_thread_id: threadId, sent_at: iso(at), received_at: null,
        created_at: iso(at),
      })
      app.gmail_thread_id = threadId
      app.last_outbound_at = iso(at)
    }
    const reply = () => {
      const at = event('reply_received', null)
      fixture.messages.push({
        id: rnd.uuid(), cycle_id: cycleId, application_id: id, direction: 'in', template_key: null, variables: {},
        to_email: 'recruiting@example.invalid', from_email: email, subject: 'Re: [fixture]', body_html: null, body_text: null,
        triggered_by_member_id: null, state: 'received', attempts: 0, next_attempt_at: iso(at), last_error: null,
        gmail_message_id: `fixture-msg-${rnd.uuid()}`, gmail_thread_id: threadId, sent_at: null, received_at: iso(at), created_at: iso(at),
      })
      app.last_inbound_at = iso(at)
    }

    event(source === 'website' ? 'submitted' : 'added_manually', app.added_by_member_id, { source })

    // Reviews: "needs review" gets 0–1, everything else 2–3.
    const reviewCount = stage === 'applied' && outcome === null && index % 2 === 0 ? rnd.int(0, 1) : rnd.int(2, 3)
    const reviewers = [...board].sort(() => rnd.next() - 0.5).slice(0, reviewCount)
    for (const reviewer of reviewers) {
      const at = event('review_submitted', reviewer)
      const skipped = rnd.chance(0.1)
      const scores = skipped ? {} : Object.fromEntries(RUBRIC_KEYS.map((key) => [key, rnd.int(1, 4)]))
      const average = skipped ? 0 : Object.values(scores).reduce((sum, value) => sum + value, 0) / RUBRIC_KEYS.length
      fixture.reviews.push({
        id: rnd.uuid(), cycle_id: cycleId, application_id: id, reviewer_member_id: reviewer, kind: 'board',
        state: skipped ? 'skipped' : 'submitted', scores,
        recommendation: skipped ? null : average >= 3.2 ? 'strong_yes' : average >= 2.5 ? 'yes' : average >= 1.8 ? 'no' : 'strong_no',
        comment: skipped || rnd.chance(0.5) ? null : 'Synthetic review comment.', submitted_at: iso(at), created_at: iso(at), updated_at: iso(at),
      })
    }
    for (const member of board) {
      if (rnd.chance(0.15)) {
        fixture.potentialMarks.push({ cycle_id: cycleId, application_id: id, member_id: member, created_at: iso(clock) })
      }
    }
    if (rnd.chance(0.3)) {
      fixture.notes.push({ id: rnd.uuid(), cycle_id: cycleId, application_id: id, author_member_id: rnd.pick(board), body: 'Synthetic note: met at a meetup.', created_at: iso(clock) })
    }

    const stageOrder = ['applied', 'invited', 'scheduled', 'interviewed']
    const owner = rnd.pick(senders)
    if (stageOrder.indexOf(stage) >= 1) {
      app.owner_member_id = owner
      event('invited', owner)
      send('interview_invite', owner)
      if (rnd.chance(0.7) || stage !== 'invited') reply()
    }
    if (stageOrder.indexOf(stage) >= 2) {
      app.interview_at = iso(event('scheduled', owner) + rnd.int(1, 7) * DAY)
      if (rnd.chance(0.3)) app.co_interviewer_member_ids = [rnd.pick(board.filter((member) => member !== owner))]
    }
    if (stageOrder.indexOf(stage) >= 3) {
      clock = Math.max(clock, Date.parse(app.interview_at))
      event('interviewed', owner)
    }
    if (outcome) {
      const actor = outcome === 'withdrawn' && rnd.chance(0.5) ? null : rnd.pick(senders)
      app.outcome = outcome
      app.outcome_at = iso(event(outcome, actor, outcome === 'withdrawn' && actor === null ? { by: 'applicant' } : {}))
      app.outcome_by = actor
      if (outcome === 'accepted') {
        app.owner_member_id = actor
        app.final_department = Object.entries(ratings).sort((a, b) => b[1] - a[1])[0][0]
        send('acceptance', actor)
        if (rnd.chance(0.6)) reply()
      } else if (outcome === 'rejected') {
        app.rejection_reason = rnd.chance(0.5) ? 'Synthetic reason: not in Munich next semester.' : null
        send('rejection', actor)
      }
    }
    if (index === 3) {
      // One failed send so the "sending failed" state is visible.
      fixture.messages.push({
        id: rnd.uuid(), cycle_id: cycleId, application_id: id, direction: 'out', template_key: 'interview_invite',
        variables: { first_name: first }, to_email: email, from_email: null, subject: null, body_html: null, body_text: null,
        triggered_by_member_id: owner, state: 'failed', attempts: 8, next_attempt_at: iso(clock), last_error: 'Synthetic failure',
        gmail_message_id: null, gmail_thread_id: null, sent_at: null, received_at: null, created_at: iso(clock),
      })
    }
    if (outcome === null && stage === 'invited' && app.last_inbound_at === null && rnd.chance(0.5)) {
      app.follow_up_count = 2
      app.unresponsive_at = iso(clock + 12 * DAY)
    }
    app.updated_at = iso(clock)
    fixture.applications.push(app)
  }
  return fixture
}

const literal = (value) => {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return `'{${value.join(',')}}'`
  if (typeof value === 'object') return `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`
  return `'${String(value).replace(/'/g, "''")}'`
}

function insert(table, rows, conflict = 'do nothing') {
  if (!rows.length) return ''
  const columns = Object.keys(rows[0])
  const values = rows.map((row) => `(${columns.map((column) => literal(row[column])).join(', ')})`).join(',\n  ')
  return `insert into public.${table} (${columns.map((column) => `"${column}"`).join(', ')}) values\n  ${values}\non conflict ${conflict};\n`
}

/**
 * SQL that loads the fixture (after supabase/recruiting.sql). Inserts the fake members unless
 * `includeMembers` is false; the cycle insert creates its partition through the trigger.
 */
export function fixtureToSql(fixture, { includeMembers = true } = {}) {
  const members = fixture.members.map((member) => Object.fromEntries(Object.entries(member).filter(([key]) => key !== 'booking_url')))
  return [
    'begin;',
    includeMembers ? insert('members_main', members) : '',
    includeMembers
      ? fixture.members.map((member) => `update public.members_main set booking_url = ${literal(member.booking_url)} where id = ${member.id};`).join('\n')
      : '',
    insert('recruiting_cycles', [fixture.cycle]),
    insert('recruiting_applications', fixture.applications),
    insert('recruiting_reviews', fixture.reviews),
    insert('recruiting_potential_marks', fixture.potentialMarks),
    insert('recruiting_notes', fixture.notes),
    insert('recruiting_messages', fixture.messages),
    insert('recruiting_events', fixture.events),
    'commit;',
  ].join('\n')
}
