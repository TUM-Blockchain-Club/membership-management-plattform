'use client'

import {
CheckCircle2Icon
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import 'grapesjs/dist/css/grapes.min.css'
import './grapesDark.css'


export function SaveStatusBadge({
  dirty,
  status,
}: {
  dirty: boolean
  status: 'idle' | 'saving' | 'saved' | 'error'
}) {
  if (status === 'saving') {
    return (
      <Badge variant="secondary">
        <Spinner data-icon="inline-start" />
        Saving
      </Badge>
    )
  }

  if (status === 'saved') {
    return (
      <Badge variant="secondary">
        <CheckCircle2Icon data-icon="inline-start" />
        Saved
      </Badge>
    )
  }

  if (status === 'error') {
    return <Badge variant="destructive">Save failed</Badge>
  }

  return <Badge variant={dirty ? 'outline' : 'secondary'}>{dirty ? 'Unsaved changes' : 'Ready'}</Badge>
}
