// Form editor: adapter (definition <-> Puck tree) and the structural validator. The SQL side of the
// same rules runs in tests/recruiting-database.mjs against a real Postgres.
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

import { RECRUITING_DEPARTMENTS } from '../lib/recruiting/constants'
import { RECRUITING_FORM_V1, RECRUITING_FORM_V2, type RecruitingAnswers, type RecruitingFormDefinition } from '../lib/recruiting/formDefinition'
import * as adapter from '../lib/recruiting/formEditorAdapter'
import {
  RECRUITING_CORE_EDITABLE_PROPS,
  RECRUITING_NEW_QUESTION_TYPES,
  RECRUITING_SHOW_IF_SOURCE_TYPES,
  validateFormDefinition,
} from '../lib/recruiting/formSchema'
import { mapAnswersToColumns, validateApplicationAnswers } from '../lib/recruiting/validate'
import { editFormV2, NEW_DETAIL_ID, NEW_EVENT_ID, NEW_SOURCE_ID } from './fixtures/recruiting-form-edit.mjs'

const { fromEditorData, toEditorData, keyFromEditorId, emptyQuestionProps, effectiveQuestionKeys } = adapter
type Data = adapter.EditorData

const clone = <T>(value: T): T => structuredClone(value)
const questions = (data: Data) => data.root.props.steps.flatMap((step) => step.props.questions)
const question = (data: Data, key: string) => questions(data).find((item) => item.props.fieldKey === key)!
const step = (data: Data, key: string) => data.root.props.steps.find((item) => item.props.stepKey === key)!.props
const edited = (): Data => editFormV2(toEditorData(RECRUITING_FORM_V2), adapter) as Data
const validate = (data: Data, base: RecruitingFormDefinition = RECRUITING_FORM_V2) => validateFormDefinition(fromEditorData(data, { version: 100 }), { base })
const messages = (result: ReturnType<typeof validateFormDefinition>) => (result.ok ? [] : result.issues.map((issue) => issue.message))

const ratings = Object.fromEntries(RECRUITING_DEPARTMENTS.map((department, index) => [department, index % 6]))
const answers = (overrides: RecruitingAnswers = {}): RecruitingAnswers => ({
  full_name: 'Alex Example', email: 'alex@example.invalid', linkedin_url: 'linkedin.com/in/alex', in_munich: true,
  university: 'TUM', subject: 'Informatics', degree: 'Bachelor', semester: '3', blockchain_connection: 'a',
  proud_projects: 'b', stand_out: 'c', hackathon_before: false, department_ratings: ratings, hours_per_week: 10,
  privacy_consent: true, ...overrides,
})

test('versions 1 and 2 round-trip through the editor tree unchanged', () => {
  for (const definition of [RECRUITING_FORM_V1, RECRUITING_FORM_V2]) {
    const data = toEditorData(definition)
    expect(data.root.props.steps.map((item) => item.props.stepKey)).toEqual(definition.steps.map((item) => item.key))
    const back = fromEditorData(data, { version: definition.version })
    expect(back).toEqual(definition)
    // Byte-for-byte after a JSON round trip (no stray undefined/empty props).
    expect(JSON.parse(JSON.stringify(back))).toEqual(JSON.parse(JSON.stringify(definition)))
    // The tree is plain JSON, as Puck stores it.
    expect(fromEditorData(JSON.parse(JSON.stringify(data)), { version: definition.version })).toEqual(definition)
  }
})

test('the shipped versions pass the validator unchanged', () => {
  for (const definition of [RECRUITING_FORM_V1, RECRUITING_FORM_V2]) {
    const result = validateFormDefinition(definition, { base: definition })
    expect(messages(result)).toEqual([])
    expect(result.ok && result.definition).toEqual(definition)
  }
})

test('a typical edit passes validation and keeps every core question', () => {
  const result = validate(edited())
  expect(messages(result)).toEqual([])
  if (!result.ok) return
  const definition = result.definition
  expect(definition.version).toBe(100)
  expect(definition.title).toBe('Apply to TBC')
  expect(definition.fields.find((field) => field.key === 'full_name')!.label).toBe('Your full name')
  expect(definition.fields.find((field) => field.key === 'degree')!.options![0]).toEqual({ value: 'Bachelor', label: "Bachelor's degree" })
  expect(definition.fields.some((field) => field.key === 'own_initiative')).toBe(false)
  expect(definition.fields.find((field) => field.key === 'stand_out')!.step).toBe('departments')

  const eventKey = keyFromEditorId(NEW_EVENT_ID)
  const sourceKey = keyFromEditorId(NEW_SOURCE_ID)
  const detailKey = keyFromEditorId(NEW_DETAIL_ID)
  expect(eventKey).toMatch(/^q_[a-z0-9]{8}$/)
  expect(definition.fields.find((field) => field.key === eventKey)).toMatchObject({ type: 'long_text', maps_to: 'answers', step: 'your_story', maxLength: 1000, required: false, help: null })
  expect(definition.fields.find((field) => field.key === sourceKey)!.options).toEqual([
    { value: 'Instagram', label: 'Instagram' }, { value: 'A friend', label: 'A friend' }, { value: 'other', label: 'Somewhere else' },
  ])
  expect(definition.fields.find((field) => field.key === detailKey)!.showIf).toEqual({ field: sourceKey, equals: 'other' })
  for (const field of RECRUITING_FORM_V2.fields.filter((item) => item.maps_to !== 'answers')) {
    expect(definition.fields.find((item) => item.key === field.key)?.maps_to).toBe(field.maps_to)
  }
})

test('answers to an edited form validate and land in the answers column like the SQL mapping', () => {
  const result = validate(edited())
  if (!result.ok) throw new Error(messages(result).join('\n'))
  const sourceKey = keyFromEditorId(NEW_SOURCE_ID)
  const detailKey = keyFromEditorId(NEW_DETAIL_ID)
  const base = answers({ [sourceKey]: 'other', [detailKey]: ' A meetup ', [keyFromEditorId(NEW_EVENT_ID)]: 'ETHMunich' })

  const ok = validateApplicationAnswers(result.definition, base)
  expect(ok.ok).toBe(true)
  if (!ok.ok) return
  const mapped = mapAnswersToColumns(result.definition, ok.values)
  expect(mapped.answers).toMatchObject({ [sourceKey]: 'other', [detailKey]: 'A meetup', [keyFromEditorId(NEW_EVENT_ID)]: 'ETHMunich' })
  expect(mapped.columns.full_name).toBe('Alex Example')

  expect(validateApplicationAnswers(result.definition, { ...base, [detailKey]: '' })).toEqual({ ok: false, error: 'invalid_field', field: detailKey, reason: 'required' })
  expect(validateApplicationAnswers(result.definition, { ...base, [sourceKey]: 'Instagram', [detailKey]: '' }).ok).toBe(true)
  expect(validateApplicationAnswers(result.definition, { ...base, [sourceKey]: 'TikTok' })).toMatchObject({ ok: false, field: sourceKey, reason: 'option' })
})

test('core questions cannot be removed, retyped, re-mapped or have locked properties changed', () => {
  const cases: [string, (data: Data) => void, RegExp][] = [
    ['remove email', (data) => { const s = step(data, 'about_you'); s.questions = s.questions.filter((item) => item.props.fieldKey !== 'email') }, /core question .*cannot be removed/],
    ['retype in_munich', (data) => { question(data, 'in_munich').type = 'Checkbox' }, /cannot change its type/],
    ['re-map subject', (data) => { question(data, 'subject').props.maps_to = 'answers' }, /cannot change its type or where/],
    ['make github required', (data) => { question(data, 'github_url').props.required = true }, /can only be reworded/],
    ['change hours range', (data) => { question(data, 'hours_per_week').props.max = 80 }, /can only be reworded/],
    ['rename an option value', (data) => { question(data, 'semester').props.options[0].value = 'first' }, /can only be reworded/],
    ['drop a department', (data) => { question(data, 'department_ratings').props.options.pop() }, /can only be reworded/],
    ['change a condition', (data) => { question(data, 'motivation_remote').props.showIfEquals = 'true' }, /can only be reworded/],
    ['change a key', (data) => { question(data, 'linkedin_url').props.fieldKey = 'linkedin' }, /core question .*cannot be removed/],
  ]
  for (const [name, mutate, expected] of cases) {
    const data = clone(toEditorData(RECRUITING_FORM_V2))
    mutate(data)
    const result = validate(data)
    expect(result.ok, name).toBe(false)
    expect(messages(result).join('\n'), name).toMatch(expected)
  }
})

test('core wording, option labels, help, placeholders and step moves are allowed', () => {
  const data = clone(toEditorData(RECRUITING_FORM_V2))
  question(data, 'semester').props.options[10].label = '11 or more'
  question(data, 'linkedin_url').props.placeholder = 'linkedin.com/in/you'
  question(data, 'subject').props.suggestions = [{ value: 'Informatics' }]
  question(data, 'hackathon_before').props.help = 'Any similar event counts.'
  const moved = question(data, 'github_url')
  step(data, 'about_you').questions = step(data, 'about_you').questions.filter((item) => item !== moved)
  step(data, 'studies').questions.push(moved)
  expect(messages(validate(data))).toEqual([])
})

test('new questions are limited to string types stored in answers', () => {
  for (const type of ['YesNo', 'Checkbox', 'Number', 'RatingGroup', 'FileUpload', 'Consent'] as const) {
    const data = clone(toEditorData(RECRUITING_FORM_V2))
    step(data, 'your_story').questions.push({ type, props: emptyQuestionProps({ id: `${type}-abcdef12`, label: 'New', min: 0, max: 5, options: [{ value: 'a', label: 'A' }] }) })
    expect(messages(validate(data)).join('\n'), type).toMatch(/can only be short text, long text, link, email or single choice|only/)
  }
  const sneaky = clone(toEditorData(RECRUITING_FORM_V2))
  step(sneaky, 'your_story').questions.push({ type: 'ShortText', props: emptyQuestionProps({ id: 'ShortText-abcdef12', label: 'Phone', maps_to: 'phone', maxLength: 30 }) })
  expect(messages(validate(sneaky)).join('\n')).toMatch(/new questions are stored in "answers"/)

  const noLimit = clone(toEditorData(RECRUITING_FORM_V2))
  step(noLimit, 'your_story').questions.push({ type: 'LongText', props: emptyQuestionProps({ id: 'LongText-abcdef12', label: 'Essay' }) })
  expect(messages(validate(noLimit)).join('\n')).toMatch(/needs a character limit/)
})

test('duplicated questions get their own key; conditions must point backwards at a choice question', () => {
  const data = clone(toEditorData(RECRUITING_FORM_V2))
  const copy = clone(question(data, 'proud_projects'))
  copy.props.id = 'LongText-dup12345'
  step(data, 'your_story').questions.push(copy)
  const keys = effectiveQuestionKeys(data)
  expect(keys.get('field-proud_projects')).toBe('proud_projects')
  expect(keys.get('LongText-dup12345')).toBe(keyFromEditorId('LongText-dup12345'))
  expect(messages(validate(data))).toEqual([])

  const forward = clone(toEditorData(RECRUITING_FORM_V2))
  question(forward, 'blockchain_connection').props.showIfField = 'hackathon_before'
  question(forward, 'blockchain_connection').props.showIfEquals = 'true'
  expect(messages(validate(forward)).join('\n')).toMatch(/does not come before it/)

  const onText = clone(toEditorData(RECRUITING_FORM_V2))
  question(onText, 'stand_out').props.showIfField = 'proud_projects'
  question(onText, 'stand_out').props.showIfEquals = 'x'
  expect(messages(validate(onText)).join('\n')).toMatch(/conditions can only depend on/)

  const wrongValue = clone(toEditorData(RECRUITING_FORM_V2))
  question(wrongValue, 'stand_out').props.showIfField = 'university'
  question(wrongValue, 'stand_out').props.showIfEquals = 'ETH'
  expect(messages(validate(wrongValue)).join('\n')).toMatch(/condition value does not match/)
})

test('steps are fixed and every step needs a question', () => {
  const reordered = clone(toEditorData(RECRUITING_FORM_V2))
  reordered.root.props.steps.reverse()
  expect(messages(validate(reordered)).join('\n')).toMatch(/steps cannot be added, removed or reordered/)

  const empty = clone(toEditorData(RECRUITING_FORM_V2))
  step(empty, 'your_story').questions = step(empty, 'your_story').questions.filter((item) => item.props.maps_to !== 'answers')
  const studies = step(empty, 'your_story')
  const moved = studies.questions.splice(0)
  step(empty, 'departments').questions.unshift(...moved)
  expect(messages(validate(empty)).join('\n')).toMatch(/has no questions/)

  const blankTitle = clone(toEditorData(RECRUITING_FORM_V2))
  step(blankTitle, 'studies').title = '  '
  expect(messages(validate(blankTitle)).join('\n')).toMatch(/title of step 2/)
})

test('without a base the validator still requires the website and insert fields', () => {
  const definition = clone(RECRUITING_FORM_V2)
  definition.fields = definition.fields.filter((field) => field.maps_to !== 'cv_path')
  expect(messages(validateFormDefinition(definition)).join('\n')).toMatch(/"cv_path"/)
  expect(validateFormDefinition(null).ok).toBe(false)
  expect(validateFormDefinition({ ...RECRUITING_FORM_V2, fields: [] }).ok).toBe(false)
})

test('the SQL migration encodes the same editor rules', () => {
  const sql = readFileSync('supabase/recruiting_e11_form_editor.sql', 'utf8')
  const list = (values: readonly string[]) => `array[${values.map((value) => `'${value}'`).join(',')}]`
  expect(sql).toContain(list(RECRUITING_NEW_QUESTION_TYPES))
  expect(sql).toContain(list(RECRUITING_SHOW_IF_SOURCE_TYPES))
  expect(sql).toContain(list(RECRUITING_CORE_EDITABLE_PROPS))
  expect(sql).toContain(list(['about_you', 'studies', 'your_story', 'departments', 'cv_consent']))
  expect(sql).toContain(list(['full_name', 'email', 'cv_path', 'privacy_consent_at']))
  expect(sql).toMatch(/must be applied before deploying/i)
})
