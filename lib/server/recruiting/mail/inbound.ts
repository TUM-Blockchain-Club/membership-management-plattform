import 'server-only'

import { headerValue, type GmailMessageMetadata } from './gmail'
import { isMessageId, parseEmailAddress, parseEmailAddresses } from './mime'

// Google Groups can rewrite From. Preserve the applicant's original address, and
// recognize a recruiter using Reply all or the group's verified Send mail as alias.
export function classifyMessage(message: GmailMessageMetadata, group: string) {
  const header = (name: string) => headerValue(message, name)
  const from = parseEmailAddress(header('From'))
  const recipients = [...parseEmailAddresses(header('To')), ...parseEmailAddresses(header('Cc'))]
  const sent = message.labelIds?.includes('SENT')
  if (!sent && !recipients.includes(group) && !parseEmailAddresses(header('X-BeenThere')).includes(group)) return null

  const author = parseEmailAddress(header('X-Original-Sender'))
    ?? (from === group ? parseEmailAddress(header('Reply-To')) ?? from : from)
  if (!author) return null
  const domain = group.slice(group.indexOf('@'))
  const outbound = sent || author.endsWith(domain)
  const counterpart = outbound ? recipients.find(address => !address.endsWith(domain)) : author
  if (!counterpart) return null
  const internal = Number(message.internalDate)
  const rfc = header('Message-ID')?.trim()
  return {
    direction: outbound ? 'out' as const : 'in' as const,
    counterpartEmail: counterpart,
    fromEmail: author,
    toEmail: outbound ? counterpart : group,
    rfcMessageId: isMessageId(rfc) ? rfc : null,
    at: new Date(Number.isFinite(internal) && internal > 0 ? internal : Date.now()).toISOString(),
  }
}
