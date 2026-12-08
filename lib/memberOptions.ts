// Departments a member may pick for themselves while their department is still
// empty. Keep in sync with the whitelist in supabase/members_board_access.sql.
export const SELF_SELECTABLE_DEPARTMENTS: readonly string[] = [
  'Industry',
  'Web3 Talents',
  'Legal & Finance',
  'External Relations',
  'Education',
  'Marketing',
  'IT & Development',
  'Research',
] as const

// Since the statute change the President and Vice President no longer belong
// to a department. Only board members and admins assign these.
export const BOARD_ASSIGNED_DEPARTMENTS: readonly string[] = [
  'President',
  'Vice President',
] as const

export const MEMBER_DEGREES: readonly string[] = [
  'Bachelor',
  'Master',
  'PhD',
  'Associate',
  'Diploma',
  'Other',
] as const

export const MERCH_SIZES: readonly string[] = [
  'XS',
  'S',
  'M',
  'L',
  'XL',
  'XXL',
] as const

/**
 * Returns the default semester code (e.g. `WS2026` or `SS2027`) for a date.
 * Oct–Dec -> `WS{year}`, Jan–Mar -> `WS{year - 1}`, Apr–Sep -> `SS{year}`.
 */
export function defaultSemesterForDate(date: Date = new Date()): string {
  const month = date.getMonth() + 1
  const year = date.getFullYear()
  if (month >= 10) return `WS${year}`
  if (month <= 3) return `WS${year - 1}`
  return `SS${year}`
}
