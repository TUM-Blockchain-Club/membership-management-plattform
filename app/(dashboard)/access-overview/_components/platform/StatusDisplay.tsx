import {
  ArrowLeftRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleMinusIcon,
  CirclePlusIcon,
  ClipboardListIcon,
  MailCheckIcon,
  MinusIcon,
  ShieldIcon,
  UserRoundXIcon,
  type LucideIcon,
} from 'lucide-react'
import type { AccessOverviewEntry, ConnectionStatus } from '@/lib/accessOverview'
import type { MemberCellStatus, PersonRow } from './accessViews'

type Display = { label: string; icon: LucideIcon; className: string }

export const CONNECTION_DISPLAY: Record<ConnectionStatus, Display & { hint: string }> = {
  connected: {
    label: 'Connected',
    hint: 'The platform accepted our credentials just now.',
    icon: CircleCheckIcon,
    className: 'text-success',
  },
  automatic: {
    label: 'Automatic (Google Sign-In)',
    hint: 'Members get access automatically when they sign in with their TBC Gmail. No separate access management is needed.',
    icon: MailCheckIcon,
    className: 'text-primary',
  },
  failed: {
    label: 'Connection failed',
    hint: 'Credentials are stored, but the platform did not accept them or did not answer.',
    icon: CircleAlertIcon,
    className: 'text-destructive',
  },
  setup_needed: {
    label: 'Not finished',
    hint: 'The adapter is written, but its credentials are missing, so it cannot connect yet.',
    icon: CircleDashedIcon,
    className: 'text-warning',
  },
  manual: {
    label: 'Manual checklist',
    hint: 'No automatic connection. Access is checked by hand.',
    icon: ClipboardListIcon,
    className: 'text-muted-foreground',
  },
}

export const CELL_DISPLAY: Record<MemberCellStatus, Display> = {
  correct: { label: 'Correct', icon: CircleCheckIcon, className: 'text-success' },
  missing: { label: 'Missing access', icon: CirclePlusIcon, className: 'text-warning' },
  remove: { label: 'Should lose access', icon: CircleMinusIcon, className: 'text-destructive' },
  wrongRole: { label: 'Wrong role', icon: ArrowLeftRightIcon, className: 'text-warning' },
  unmatched: { label: "Can't be matched", icon: UserRoundXIcon, className: 'text-warning' },
  protectedAccounts: { label: 'Protected account', icon: ShieldIcon, className: 'text-muted-foreground' },
  none: { label: 'Not applicable', icon: MinusIcon, className: 'text-muted-foreground/60' },
  unknown: { label: 'Not checked', icon: CircleDashedIcon, className: 'text-muted-foreground/60' },
}

const formatRole = (role: string) => {
  const text = role.replaceAll('_', ' ').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export function describeRole(
  entry: Pick<AccessOverviewEntry, 'currentRole' | 'expectedRole' | 'missingField'> | PersonRow,
) {
  if (entry.missingField) return `${entry.missingField} missing`
  if (entry.currentRole && entry.expectedRole)
    return `${formatRole(entry.currentRole)} → ${formatRole(entry.expectedRole)}`
  const role = entry.expectedRole ?? entry.currentRole
  return role ? formatRole(role) : null
}

/** Shown next to a name; Active is the normal case and gets no badge. */
export const isNonActive = (status: string | null | undefined): status is string =>
  Boolean(status && status !== 'Active')
