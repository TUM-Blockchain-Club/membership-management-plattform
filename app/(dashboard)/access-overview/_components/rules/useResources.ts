import { useState } from 'react'
import useSWR from 'swr'
import { toast } from 'sonner'
import { type AccessResourceList, type RulebookPlatform } from '@/lib/accessRules'
import { loadAccessData, LOAD_ON_REQUEST } from '../loadAccessData'
import { type ListOption } from './TagListField'

/** Groups or teams read from the platform, for the picker. Never calls the platform unless asked. */
export function useResources(platform: RulebookPlatform) {
  const url = platform.resourceLists.length ? `/api/access-resources/${platform.id}` : null
  const { data, error, mutate } = useSWR(url, loadAccessData<AccessResourceList>, LOAD_ON_REQUEST)
  const [reading, setReading] = useState(false)

  async function readFromPlatform() {
    if (!url) return
    setReading(true)
    try {
      const response = await fetch(url, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(60_000) })
      const payload = await response.json().catch(() => null)
      if (!response.ok || !payload) throw new Error(payload?.error || `Could not read ${platform.name}.`)
      await mutate(payload as AccessResourceList, { revalidate: false })
      if ((payload as AccessResourceList).error) toast.warning((payload as AccessResourceList).error)
      else toast.success(`Read the ${platform.name} list and who is in each.`)
    } catch (readError) {
      toast.error(readError instanceof Error ? readError.message : `Could not read ${platform.name}.`)
    } finally {
      setReading(false)
    }
  }

  async function renameResource(key: string, name: string | null) {
    if (!url) return
    const response = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, name }),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok || !payload) throw new Error(payload?.error || 'Could not save the name.')
    await mutate(payload as AccessResourceList, { revalidate: false })
  }

  const options: ListOption[] | undefined =
    data && data.readAt !== null
      ? data.resources
          .map((resource) => ({
            value: resource.key,
            label: resource.name,
            description: resource.memberCount !== null ? `${resource.memberCount} in it` : resource.description,
          }))
          .sort((a, b) => (a.label ?? a.value).localeCompare(b.label ?? b.value))
      : undefined
  return { url, data, error, options, reading, readFromPlatform, renameResource }
}
