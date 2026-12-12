// TS mirror of `recruiting_member_can` (supabase/recruiting.sql). The database re-checks every
// mutation; this module only decides what the UI shows and what routes accept up front.
import type { RecruitingCapability } from './constants'
import type { RecruitingCapabilities } from './types'

export type RecruitingPermissionMember = {
  Role?: string | null
  Department?: string | null
}

export const RECRUITING_ADMIN_SCOPE = 'recruiting'

export const NO_RECRUITING_CAPABILITIES: RecruitingCapabilities = {
  access: false,
  edit_templates: false,
  manage_cycles: false,
}

export function isBoardMember(member: RecruitingPermissionMember | null | undefined): boolean {
  return member?.Role?.trim() === 'Board Member'
}

/** `Department` may hold several comma-separated values. */
export function isPresidentOrVicePresident(member: RecruitingPermissionMember | null | undefined): boolean {
  return (member?.Department ?? '')
    .split(',')
    .map((part) => part.trim())
    .some((part) => part === 'President' || part === 'Vice President')
}

/**
 * Capabilities for a member:
 * - `access`: Board Member or the delegated `recruiting` admin scope.
 * - `edit_templates`: Board Member.
 * - `manage_cycles` (create semesters, edit dates, reopen outcomes): Board Member who is President or VP.
 */
export function getRecruitingCapabilities(
  member: RecruitingPermissionMember | null | undefined,
  hasRecruitingScope: boolean,
): RecruitingCapabilities {
  if (!member) return NO_RECRUITING_CAPABILITIES
  const board = isBoardMember(member)
  return {
    access: board || hasRecruitingScope,
    edit_templates: board,
    manage_cycles: board && isPresidentOrVicePresident(member),
  }
}

export function hasRecruitingCapability(
  capabilities: RecruitingCapabilities,
  capability: RecruitingCapability,
): boolean {
  return capabilities[capability] === true
}

/**
 * Sidebar/page visibility. Follows the effective board-tool rule from AGENTS.md: Normal Member View
 * (`forceMemberView`) hides the workspace even for Board Members. APIs still use the real capabilities.
 */
export function canShowRecruitingWorkspace(options: {
  isBoardMember: boolean
  hasRecruitingScope: boolean
  forceMemberView: boolean
}): boolean {
  return (options.isBoardMember || options.hasRecruitingScope) && !options.forceMemberView
}
