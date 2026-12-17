import type { RoleOption, RulebookPlatform, RulebookRule, RuleSubjectType } from '@/lib/accessRules'

export type CellKey = { platformId: string; subjectType: RuleSubjectType; subjectValue: string }

// Like the server's findStoredRule: an exact spelling first, then departments case-insensitively.
const exactKey = (platformId: string, subjectType: string, subjectValue: string) =>
  `${platformId}|${subjectType}|${subjectType === 'department' ? subjectValue.trim() : subjectValue}`
const looseKey = (platformId: string, subjectType: string, subjectValue: string) =>
  subjectType === 'department' ? `${platformId}|department|${subjectValue.trim().toLowerCase()}` : null

export function indexRules(rules: readonly RulebookRule[]) {
  const exact = new Map<string, RulebookRule>()
  const loose = new Map<string, RulebookRule>()
  for (const rule of rules) {
    const exactRuleKey = exactKey(rule.platformId, rule.subjectType, rule.subjectValue)
    if (!exact.has(exactRuleKey)) exact.set(exactRuleKey, rule)
    const key = looseKey(rule.platformId, rule.subjectType, rule.subjectValue)
    if (key && !loose.has(key)) loose.set(key, rule)
  }
  return (cell: CellKey) => {
    const found = exact.get(exactKey(cell.platformId, cell.subjectType, cell.subjectValue))
    const key = looseKey(cell.platformId, cell.subjectType, cell.subjectValue)
    return found ?? (key ? loose.get(key) : undefined)
  }
}

export const findCellRule = (rules: readonly RulebookRule[], cell: CellKey) => indexRules(rules)(cell)

export function findRole(platform: RulebookPlatform, roleId: string | null): RoleOption | undefined {
  return roleId === null ? undefined : platform.roles.find((role) => role.id === roleId)
}

/** The role's label, or the stored text when a rule uses a role the catalog does not list. */
export const roleLabel = (platform: RulebookPlatform, roleId: string) => findRole(platform, roleId)?.label ?? roleId
