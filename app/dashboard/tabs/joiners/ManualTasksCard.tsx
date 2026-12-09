'use client'

import { ClipboardListIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import type { JoinerManualTask } from '@/lib/joiners/types'

const PLATFORM_LABELS: Record<string, string> = {
  notion: 'Notion',
  'google-workspace': 'Google Workspace',
  tally: 'Tally',
  github: 'GitHub',
  vercel: 'Vercel',
  vaultwarden: 'Vaultwarden',
  supabase: 'Supabase',
  strapi: 'Strapi',
  mailgun: 'Mailgun',
  plausible: 'Plausible',
  whatsapp: 'WhatsApp',
  ghost: 'Ghost',
}

function formatPlatformLabel(platform: string): string {
  return PLATFORM_LABELS[platform.toLowerCase()] ?? platform
}

export function ManualTasksCard({ tasks }: { tasks: readonly JoinerManualTask[] }) {
  if (tasks.length === 0) return null

  const grouped = new Map<string, JoinerManualTask[]>()
  for (const task of tasks) {
    const key = task.platform.toLowerCase()
    const list = grouped.get(key) ?? []
    list.push(task)
    grouped.set(key, list)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <ClipboardListIcon className="size-5 text-primary" />
          To do by hand
        </CardTitle>
        <CardDescription>
          Everything that could not be granted automatically, grouped by platform with the address to invite.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {[...grouped.entries()].map(([platform, items]) => (
          <div key={platform} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-semibold">{formatPlatformLabel(platform)}</h4>
              <Badge variant="secondary">{items.length}</Badge>
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {items.map((item, index) => (
                <li
                  key={`${platform}-${item.target}-${item.memberName ?? index}-${index}`}
                  className="flex flex-col gap-1 px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <span className="font-medium">{item.memberName || 'Joiner'}</span>
                    <span className="mx-2 text-muted-foreground">·</span>
                    <span className="font-mono text-xs text-foreground/90">{item.target || 'Missing address'}</span>
                  </div>
                  <span className="text-xs text-muted-foreground">{item.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
