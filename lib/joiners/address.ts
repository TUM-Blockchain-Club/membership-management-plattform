export const DEFAULT_CLUB_DOMAIN = 'tum-blockchain.com'

const GERMAN_UMLAUT_MAP: Record<string, string> = {
  ä: 'ae',
  ö: 'oe',
  ü: 'ue',
  ß: 'ss',
  ẞ: 'ss',
}

const LOCAL_PART_PATTERN = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/
const DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

function normalizeNameToken(value: string): string {
  const replaced = value
    .toLowerCase()
    .replace(/[äöüßẞ]/g, (char) => GERMAN_UMLAUT_MAP[char] ?? char)
  const strippedAccents = replaced.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return strippedAccents
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Generates a lower-case `first.last@domain` club email address from a joiner's
 * first and last name, or `null` when either part has no usable Latin characters.
 */
export function generateClubAddress(
  firstName: string,
  lastName: string,
  domain: string = DEFAULT_CLUB_DOMAIN,
): string | null {
  const normalizedDomain = domain.trim().toLowerCase()
  if (!normalizedDomain || !DOMAIN_PATTERN.test(normalizedDomain)) {
    return null
  }

  const firstWords = firstName.trim().split(/\s+/).filter(Boolean)
  const lastWords = lastName.trim().split(/\s+/).filter(Boolean)
  if (firstWords.length === 0 || lastWords.length === 0) {
    return null
  }

  const firstPart = normalizeNameToken(firstWords[0])
  const lastPart = lastWords
    .map((word) => normalizeNameToken(word))
    .join('')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')

  if (!firstPart || !lastPart) {
    return null
  }

  const candidate = `${firstPart}.${lastPart}@${normalizedDomain}`
  return isValidClubAddress(candidate, normalizedDomain) ? candidate : null
}

/**
 * Suggests the next free club email address by appending an incrementing integer
 * starting at `2` to the local part until no collision exists in `taken`.
 */
export function suggestNextFreeAddress(
  baseAddress: string,
  taken: ReadonlySet<string>,
): string {
  const normalizedBase = baseAddress.trim().toLowerCase()
  const atIndex = normalizedBase.indexOf('@')
  if (atIndex <= 0 || atIndex === normalizedBase.length - 1) {
    throw new Error('Invalid base club address')
  }

  const localPart = normalizedBase.slice(0, atIndex)
  const domainPart = normalizedBase.slice(atIndex + 1)
  const takenLower = new Set<string>()
  for (const entry of taken) {
    takenLower.add(entry.trim().toLowerCase())
  }

  if (!takenLower.has(normalizedBase)) {
    return normalizedBase
  }

  let suffix = 2
  while (true) {
    const candidate = `${localPart}${suffix}@${domainPart}`
    if (!takenLower.has(candidate)) {
      return candidate
    }
    suffix += 1
  }
}

/**
 * Checks whether `email` is a syntactically valid address on `domain`.
 */
export function isValidClubAddress(
  email: string,
  domain: string = DEFAULT_CLUB_DOMAIN,
): boolean {
  const normalizedEmail = email.trim().toLowerCase()
  const normalizedDomain = domain.trim().toLowerCase()
  if (!normalizedEmail || !normalizedDomain || !DOMAIN_PATTERN.test(normalizedDomain)) {
    return false
  }

  const parts = normalizedEmail.split('@')
  if (parts.length !== 2) {
    return false
  }

  const [localPart, emailDomain] = parts
  if (emailDomain !== normalizedDomain) {
    return false
  }
  if (localPart.length === 0 || localPart.length > 64 || localPart.includes('..')) {
    return false
  }

  return LOCAL_PART_PATTERN.test(localPart)
}
