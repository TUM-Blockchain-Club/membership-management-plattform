'use client'

import { useState,useTransition } from 'react'
import {
PencilIcon,SaveIcon
} from 'lucide-react'
import { toast } from 'sonner'
import { DatePicker } from '@/components/shared/DatePicker'
import { Button } from '@/components/ui/button'
import {
Card,
CardContent,CardHeader,
CardTitle
} from '@/components/ui/card'
import {
Field,
FieldDescription,
FieldGroup,
FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import type { LinkAnalyticsSummary } from '@/lib/server/linkAnalytics'
import { MetadataFormState,toFormState } from './linkAnalyticsUtils'


export function MetadataEditor({
  link,
  onUpdated,
}: {
  link: LinkAnalyticsSummary
  onUpdated: (link: LinkAnalyticsSummary) => void
}) {
  const [form, setForm] = useState(() => toFormState(link))
  const [isPending, startTransition] = useTransition()

  const updateForm = (key: keyof MetadataFormState, value: string) => {
    setForm((current) => ({ ...current, [key]: value }))
  }

  const save = () => {
    startTransition(async () => {
      const response = await fetch(`/api/link-redirects/${link.definition.year}/${link.definition.slug}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })

      const payload = (await response.json()) as {
        definition?: LinkAnalyticsSummary['definition']
        error?: string
      }

      if (!response.ok || !payload.definition) {
        toast.error(payload.error ?? 'Could not update link metadata.')
        return
      }

      onUpdated({
        ...link,
        definition: payload.definition,
      })
      toast.success('Link metadata updated.')
    })
  }

  return (
    <Card className="border-white/10 bg-white/[0.03]">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-white">
          <PencilIcon data-icon="inline-start" />
          Deployment Metadata
        </CardTitle>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="display_label">Display Name</FieldLabel>
            <Input
              id="display_label"
              value={form.display_label}
              onChange={(event) => updateForm('display_label', event.target.value)}
              placeholder={link.definition.label}
            />
            <FieldDescription>
              Manual dashboard name. Leave empty to use the synced label.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="target_url">Destination URL</FieldLabel>
            <Input
              id="target_url"
              value={form.target_url}
              onChange={(event) => updateForm('target_url', event.target.value)}
              placeholder="https://conference26.tum-blockchain.com/"
            />
            <FieldDescription>
              Hardlinks keep redirecting to the hardcoded destination until `pnpm promote:links` is run in the redirect repo.
            </FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="deployment_region">Region</FieldLabel>
            <Input
              id="deployment_region"
              value={form.deployment_region}
              onChange={(event) => updateForm('deployment_region', event.target.value)}
              placeholder="Munich, Garching, Berlin..."
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="deployment_location">Location</FieldLabel>
            <Input
              id="deployment_location"
              value={form.deployment_location}
              onChange={(event) => updateForm('deployment_location', event.target.value)}
              placeholder="Main campus entrance, conference booth..."
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="deployed_at">Deployed At</FieldLabel>
            <DatePicker
              id="deployed_at"
              value={form.deployed_at}
              onChange={(value) => updateForm('deployed_at', value)}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="deployment_notes">Notes</FieldLabel>
            <Textarea
              id="deployment_notes"
              value={form.deployment_notes}
              onChange={(event) => updateForm('deployment_notes', event.target.value)}
              placeholder="Where this QR code was placed, how many prints, who deployed it..."
              rows={5}
            />
            <FieldDescription>
              Keep this about the campaign placement, not individual visitors.
            </FieldDescription>
          </Field>
          <Button type="button" onClick={save} disabled={isPending}>
            {isPending ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
            Save Metadata
          </Button>
        </FieldGroup>
      </CardContent>
    </Card>
  )
}
