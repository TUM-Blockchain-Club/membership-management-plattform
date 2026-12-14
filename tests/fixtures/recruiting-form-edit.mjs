// A typical edit of form version 2, done on the editor tree the way the Puck UI would: reword core
// questions, rename an option label, delete a non-core question, move one, and add three new
// questions (one conditional). Synthetic text only. Shared by tests/recruiting-form-editor.spec.ts
// and tests/recruiting-database.mjs (so the SQL validator sees exactly what the editor produces).

export const NEW_EVENT_ID = 'LongText-0f1e2d3c-4b5a-4968-8776-a1b2c3d4e5f6'
export const NEW_SOURCE_ID = 'SingleChoice-11111111-2222-4333-8444-555566667777'
export const NEW_DETAIL_ID = 'ShortText-99999999-8888-4777-8666-0123456789ab'

/** Returns a new editor tree; `adapter` is lib/recruiting/formEditorAdapter.ts. */
export function editFormV2(data, adapter) {
  const next = structuredClone(data)
  const step = (key) => next.root.props.steps.find((item) => item.props.stepKey === key).props
  const question = (key) => next.root.props.steps.flatMap((item) => item.props.questions).find((item) => item.props.fieldKey === key).props

  next.root.props.title = 'Apply to TBC'
  step('your_story').title = 'Your story so far'
  question('full_name').label = 'Your full name'
  question('email').help = 'All updates go to this address.'
  question('degree').options.find((option) => option.value === 'Bachelor').label = "Bachelor's degree"
  question('privacy_consent').checkboxLabel = 'I agree that my answers are stored for the application process.'

  // Delete a non-core question and move another one to a later step.
  const story = step('your_story')
  story.questions = story.questions.filter((item) => item.props.fieldKey !== 'own_initiative')
  const standOut = story.questions.find((item) => item.props.fieldKey === 'stand_out')
  story.questions = story.questions.filter((item) => item !== standOut)
  step('departments').questions.push(standOut)

  // New questions (no key yet: the adapter derives it from the editor id).
  story.questions.push({
    type: 'LongText',
    props: adapter.emptyQuestionProps({ id: NEW_EVENT_ID, label: 'Which blockchain event did you enjoy most?', maxLength: 1000 }),
  })
  const sourceKey = adapter.keyFromEditorId(NEW_SOURCE_ID)
  step('departments').questions.push(
    {
      type: 'SingleChoice',
      props: adapter.emptyQuestionProps({
        id: NEW_SOURCE_ID,
        label: 'How did you hear about us?',
        required: true,
        options: [{ value: '', label: 'Instagram' }, { value: '', label: 'A friend' }, { value: 'other', label: 'Somewhere else' }],
      }),
    },
    {
      type: 'ShortText',
      props: adapter.emptyQuestionProps({ id: NEW_DETAIL_ID, label: 'Where?', required: true, maxLength: 200, showIfField: sourceKey, showIfEquals: 'other' }),
    },
  )
  return next
}
