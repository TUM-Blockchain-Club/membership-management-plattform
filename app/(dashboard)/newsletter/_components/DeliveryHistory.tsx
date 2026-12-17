'use client'

import {
MailIcon,
RefreshCwIcon
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
Empty,
EmptyDescription,
EmptyHeader,
EmptyMedia,
EmptyTitle,
} from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'
import type { NewsletterDelivery } from './types'
import 'grapesjs/dist/css/grapes.min.css'
import './grapesDark.css'
import { formatUpdatedAt } from './newsletterFormat'


export function DeliveryBadge({ status }: { status: NewsletterDelivery['status'] }) {
  if (status === 'failed') return <Badge variant="destructive">Failed</Badge>
  if (status === 'delivered') return <Badge variant="secondary">Delivered</Badge>
  return <Badge variant="outline">Sent</Badge>
}

export function DeliveryHistory({
  deliveries,
  loading,
  onRefresh,
  onRefreshDelivery,
}: {
  deliveries: NewsletterDelivery[]
  loading: boolean
  onRefresh: () => void
  onRefreshDelivery: (delivery: NewsletterDelivery) => void
}) {
  if (loading && deliveries.length === 0) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner />
        Loading delivery history
      </div>
    )
  }

  if (deliveries.length === 0) {
    return (
      <Empty className="min-h-32">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MailIcon />
          </EmptyMedia>
          <EmptyTitle>No sends yet</EmptyTitle>
          <EmptyDescription>Test and campaign sends will appear here.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="icon-sm" disabled={loading} onClick={onRefresh}>
          {loading ? <Spinner /> : <RefreshCwIcon />}
          <span className="sr-only">Refresh delivery history</span>
        </Button>
      </div>
      {deliveries.map((delivery) => {
        const opened = delivery.event_summary.opened ?? 0
        const clicked = delivery.event_summary.clicked ?? 0
        const failed = delivery.event_summary.failed ?? 0

        return (
          <div key={delivery.id} className="rounded-lg border bg-muted/20 p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <DeliveryBadge status={delivery.status} />
                  <Badge variant="outline">{delivery.delivery_type === 'test' ? 'Test' : 'Campaign'}</Badge>
                </div>
                <p className="mt-2 truncate text-sm font-medium">{delivery.subject}</p>
                <p className="truncate text-xs text-muted-foreground">{delivery.recipient}</p>
                <p className="mt-1 text-xs text-muted-foreground">{formatUpdatedAt(delivery.created_at)}</p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={loading || !delivery.mailgun_message_id}
                onClick={() => onRefreshDelivery(delivery)}
              >
                <RefreshCwIcon />
                <span className="sr-only">Refresh delivery status</span>
              </Button>
            </div>
            {(opened > 0 || clicked > 0 || failed > 0 || delivery.last_event) && (
              <div className="mt-3 flex flex-wrap gap-2">
                {delivery.last_event && <Badge variant="secondary">{delivery.last_event}</Badge>}
                {opened > 0 && <Badge variant="outline">{opened} opened</Badge>}
                {clicked > 0 && <Badge variant="outline">{clicked} clicked</Badge>}
                {failed > 0 && <Badge variant="destructive">{failed} failed</Badge>}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
