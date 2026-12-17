'use client'

import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { useState, useTransition } from 'react'
import { PlusIcon, SaveIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import type { LinkAnalyticsSummary, LinkDefinition } from '@/lib/server/linkAnalytics'
import { getDefaultLinkYear, createEmptyLinkSummary } from './linkAnalyticsUtils'

export function SoftLinkCreator({
  types,
  campaigns,
  windowDays,
  onCreated,
}: {
  types: string[]
  campaigns: string[]
  windowDays: number
  onCreated: (link: LinkAnalyticsSummary) => void
}) {
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({
    year: getDefaultLinkYear(),
    slug: '',
    label: '',
    target_url: '',
    origin: 'flyer',
    campaign: '',
  })
  const [isPending, startTransition] = useTransition()

  const updateForm = (key: keyof typeof form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }))
  }

  const create = () => {
    startTransition(async () => {
      const response = await fetch('/api/link-redirects', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          variant: form.slug,
        }),
      })

      const payload = (await response.json()) as {
        definition?: LinkDefinition
        error?: string
      }

      if (!response.ok || !payload.definition) {
        toast.error(payload.error ?? 'Could not create soft link.')
        return
      }

      onCreated(createEmptyLinkSummary(payload.definition, windowDays))
      setOpen(false)
      setForm((current) => ({
        ...current,
        year: getDefaultLinkYear(),
        slug: '',
        label: '',
        target_url: '',
      }))
      toast.success('Soft link created.')
    })
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm">
          <PlusIcon data-icon="inline-start" />
          New Softlink
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create Softlink</DialogTitle>
          <DialogDescription>
            This path works immediately through Supabase fallback. Promoting it later keeps the exact same URL.
          </DialogDescription>
        </DialogHeader>
        <FieldGroup>
          <div className="grid gap-4 sm:grid-cols-[6rem_1fr]">
            <Field>
              <FieldLabel htmlFor="soft_year">Year</FieldLabel>
              <Input id="soft_year" value={form.year} onChange={(event) => updateForm('year', event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="soft_slug">Slug</FieldLabel>
              <Input
                id="soft_slug"
                value={form.slug}
                onChange={(event) => updateForm('slug', event.target.value)}
                placeholder="fly-21"
              />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="soft_label">Name</FieldLabel>
            <Input
              id="soft_label"
              value={form.label}
              onChange={(event) => updateForm('label', event.target.value)}
              placeholder="Flyer 21"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="soft_target_url">Destination</FieldLabel>
            <Input
              id="soft_target_url"
              value={form.target_url}
              onChange={(event) => updateForm('target_url', event.target.value)}
              placeholder="https://conference26.tum-blockchain.com/"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="soft_origin">Type</FieldLabel>
              <SearchableSelect
                id="soft_origin"
                label="Type"
                value={form.origin}
                onChange={(value) => updateForm('origin', value)}
                allowCreate
                disabled={isPending}
                options={types.map((value) => ({ value, label: value }))}
              />
              <FieldDescription>
                The material or channel, for example flyer, roll-up, poster, or instagram.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="soft_campaign">Campaign</FieldLabel>
              <SearchableSelect
                id="soft_campaign"
                label="Campaign"
                value={form.campaign}
                onChange={(value) => updateForm('campaign', value)}
                allowCreate
                disabled={isPending}
                options={campaigns.map((value) => ({ value, label: value }))}
              />
              <FieldDescription>
                Groups related links for reporting, for example conference-2026 or flyer-2026.
              </FieldDescription>
            </Field>
          </div>
          <Button type="button" onClick={create} disabled={isPending}>
            {isPending ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
            Create Softlink
          </Button>
        </FieldGroup>
      </DialogContent>
    </Dialog>
  )
}
