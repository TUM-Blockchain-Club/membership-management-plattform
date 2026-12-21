'use client'

import { mailStatus } from '../processing'

// Email history of one application for the side panel (E4): chronological list of sent emails
// and applicant replies (headers only), send state with Retry, "Open in Google Groups" and a
// waiting-on summary from lib/recruiting/indicators.ts.
import { useState } from 'react'
import useSWR from 'swr'
import { toast } from 'sonner'
import { ArrowDownLeft, ArrowUpRight, ExternalLink, Info, RotateCw } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { getRecruitingIndicators, RECRUITING_UNRESPONSIVE_HINT } from '@/lib/recruiting/indicators'
import { RECRUITING_TEMPLATE_DEFINITIONS } from '@/lib/recruiting/templateDefinitions'
import type { RecruitingTemplateKey } from '@/lib/recruiting/constants'
import type { RecruitingMailDeliveryStatus } from '@/lib/recruiting/types'
import type { RecruitingHistoryMessage, RecruitingMessagesResponse } from '@/lib/server/recruiting/mail/history'

export type EmailHistoryProps = { applicationId: string }

export const messagesKey = (applicationId: string) =>
  `/api/recruiting/applications/${encodeURIComponent(applicationId)}/messages`

type MessagesPayload = RecruitingMessagesResponse & { mail_delivery?: RecruitingMailDeliveryStatus }

const fetcher = async (url: string): Promise<MessagesPayload> => {
  const response = await fetch(url, { cache: 'no-store' })
  const body = await response.json().catch(() => null)
  if (!response.ok || !body?.ok) throw new Error(body?.message ?? 'Could not load the email history.')
  return body as MessagesPayload
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const formatDate = (value: string | null) => (value ? dateFormat.format(new Date(value)) : null)

/** The recruiting@ Google Group's conversations with this applicant (search by their address). */
export const groupConversationsUrl = (mailbox: string, applicantEmail: string) => {
  const at = mailbox.lastIndexOf('@')
  const group = encodeURIComponent(mailbox.slice(0, at))
  const domain = encodeURIComponent(mailbox.slice(at + 1))
  return `https://groups.google.com/a/${domain}/g/${group}/search?q=${encodeURIComponent(applicantEmail)}`
}

function messageLabel(message: RecruitingHistoryMessage): string {
  if (message.direction === 'in') return 'Reply from applicant'
  if (!message.template_key) return 'Reply from the board'
  return RECRUITING_TEMPLATE_DEFINITIONS[message.template_key as RecruitingTemplateKey]?.label ?? message.template_key
}

function isSupersededError(error: string | null | undefined): boolean {
  return error === 'superseded_by_transition' || error === 'message_obsolete'
}

function StateBadge({ message }: { message: RecruitingHistoryMessage }) {
  if (message.last_error === 'superseded_by_transition') {
    return <Badge variant="outline">Superseded</Badge>
  }
  if (message.last_error === 'message_obsolete') {
    return <Badge variant="outline">Cancelled</Badge>
  }
  switch (message.state) {
    case 'sent':
      return <Badge variant="secondary">Sent</Badge>
    case 'received':
      return <Badge variant="secondary">Received</Badge>
    case 'sending':
      return <Badge variant="outline">Sending…</Badge>
    case 'queued':
      return <Badge variant="outline">{message.attempts > 0 ? 'Retrying' : 'Queued'}</Badge>
    case 'failed':
      return <Badge variant="destructive">Failed</Badge>
    default:
      return null
  }
}

export function EmailHistory({ applicationId }: EmailHistoryProps) {
  const url = messagesKey(applicationId)
  const { data, error, isLoading, mutate } = useSWR(url, fetcher, { revalidateOnFocus: true, refreshInterval: (value) =>
    value?.messages.some((message) => message.state === 'queued' || message.state === 'sending') ? 30_000 : 0 })
  const [retrying, setRetrying] = useState<string | null>(null)

  const retry = async (messageId: string) => {
    setRetrying(messageId)
    try {
      const response = await fetch(`${url}/${encodeURIComponent(messageId)}/retry`, { method: 'POST' })
      const body = await response.json().catch(() => null)
      if (!response.ok || !body?.ok) throw new Error(body?.message ?? 'Could not retry the email.')
      if (body.state === 'sent') toast.success('Email sent.')
      else toast.message(mailStatus('queued'))
      await mutate()
    } catch (retryError) {
      toast.error(retryError instanceof Error ? retryError.message : 'Could not retry the email.')
    } finally {
      setRetrying(null)
    }
  }

  if (isLoading) {
    return (
      <section aria-label="Email history" className="space-y-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </section>
    )
  }
  if (error || !data) {
    return (
      <section aria-label="Email history" className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{error instanceof Error ? error.message : 'Could not load the email history.'}</span>
        <Button size="sm" variant="outline" onClick={() => mutate()}>Try again</Button>
      </section>
    )
  }

  const { application, messages, mailbox, mail_delivery: mailDelivery } = data
  const indicators = getRecruitingIndicators(application)

  let summary: string | null = null
  if (indicators.waitingOn === 'applicant') {
    summary = `Waiting on the applicant for ${indicators.daysWaiting ?? 0} day${indicators.daysWaiting === 1 ? '' : 's'}.`
  } else if (indicators.waitingOn === 'board') {
    summary = `Waiting on the board for ${indicators.daysWaiting ?? 0} day${indicators.daysWaiting === 1 ? '' : 's'}.`
  }
  const nextFollowUp = application.automation_enabled ? formatDate(application.next_follow_up_at) : null

  return (
    <section aria-label="Email history" className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Emails</h3>
        {messages.length > 0 && application.email ? (
          <Button asChild size="sm" variant="outline">
            <a href={groupConversationsUrl(mailbox, application.email)} target="_blank" rel="noopener noreferrer">
              <ExternalLink aria-hidden />
              Open in Google Groups
            </a>
          </Button>
        ) : null}
      </div>

      {mailDelivery && mailDelivery.mode !== 'live' ? (
        <Alert data-testid="email-delivery-banner">
          <Info className="size-4" aria-hidden />
          <AlertDescription>
            {mailDelivery.mode === 'preview'
              ? `Preview mode is active. Outbound emails are redirected to ${mailDelivery.preview_recipient ?? 'the designated test address'} instead of applicants.`
              : 'Email delivery is disabled in this environment. Outbound emails stay queued and are not sent.'}
          </AlertDescription>
        </Alert>
      ) : null}

      {summary || indicators.unresponsive || nextFollowUp || !application.automation_enabled ? (
        <div className="space-y-1 rounded-md border bg-muted/40 px-3 py-2 text-muted-foreground">
          {summary ? (
            <p className={indicators.tone === 'red' ? 'text-destructive' : indicators.tone === 'amber' ? 'text-amber-700 dark:text-amber-400' : undefined}>
              {summary}
            </p>
          ) : null}
          {indicators.unresponsive ? <p className="text-destructive">{RECRUITING_UNRESPONSIVE_HINT}</p> : null}
          {nextFollowUp ? (
            <p>Follow-up {Math.min(application.follow_up_count + 1, 2)} of 2 is due {nextFollowUp} unless they reply.</p>
          ) : null}
          {!application.automation_enabled ? <p>Automatic emails are off for this semester.</p> : null}
        </div>
      ) : null}

      {messages.length === 0 ? (
        <p className="text-muted-foreground">No emails yet.</p>
      ) : (
        <ol className="space-y-2">
          {messages.map((message) => {
            const inbound = message.direction === 'in'
            const at = formatDate(message.sent_at ?? message.received_at ?? message.created_at)
            return (
              <li key={message.id} className="flex gap-3 rounded-md border px-3 py-2">
                <span
                  className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${inbound ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-primary/10 text-primary'}`}
                  aria-label={inbound ? 'Received' : 'Sent'}
                >
                  {inbound ? <ArrowDownLeft className="size-3.5" aria-hidden /> : <ArrowUpRight className="size-3.5" aria-hidden />}
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{messageLabel(message)}</span>
                    {message.follow_up_number ? <Badge variant="outline">Follow-up {message.follow_up_number}</Badge> : null}
                    <StateBadge message={message} />
                  </div>
                  {message.subject ? <p className="truncate text-muted-foreground" title={message.subject}>{message.subject}</p> : null}
                  <p className="text-xs text-muted-foreground">
                    {at}
                    {message.state === 'queued' && message.attempts > 0 ? ` · next try ${formatDate(message.next_attempt_at)}` : ''}
                    {message.attempts > 1 ? ` · ${message.attempts} attempts` : ''}
                  </p>
                  {isSupersededError(message.last_error) ? (
                    <p className="text-xs text-muted-foreground">
                      {message.last_error === 'superseded_by_transition'
                        ? 'Superseded by a later pipeline change.'
                        : 'Cancelled because the application state changed.'}
                    </p>
                  ) : (message.state === 'failed' || (message.state === 'queued' && message.last_error)) && message.last_error ? (
                    <p className="text-xs break-words text-destructive">{message.last_error}</p>
                  ) : null}
                </div>
                {!isSupersededError(message.last_error) && (message.state === 'failed' || (message.state === 'queued' && message.attempts > 0)) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="self-start"
                    disabled={retrying === message.id}
                    onClick={() => retry(message.id)}
                  >
                    <RotateCw aria-hidden className={retrying === message.id ? 'animate-spin' : undefined} />
                    Retry
                  </Button>
                ) : null}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
