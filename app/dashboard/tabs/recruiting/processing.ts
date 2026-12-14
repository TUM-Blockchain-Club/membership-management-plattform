import type { RecruitingApplicationListItem } from '@/lib/recruiting/types'

export const isRecruitingPreview = process.env.NEXT_PUBLIC_RECRUITING_PREVIEW === 'true'

export function mailStatus(state: NonNullable<RecruitingApplicationListItem['pending_message_state']>) {
  if (state === 'failed') return 'Email failed to send. Retry from the Email tab.'
  if (state === 'sending') return 'Sending email…'
  if (isRecruitingPreview) return 'Email queued. Preview sends only to the designated test address.'
  return 'Email queued for the next delivery run.'
}
