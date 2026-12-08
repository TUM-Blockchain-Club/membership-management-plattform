import { randomInt } from "node:crypto"

import {
  canManageAccessProvisioning,
  GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
  GOOGLE_WORKSPACE_BOARD_GROUP,
  GOOGLE_WORKSPACE_DEPARTMENT_GROUPS,
  type PolicyMember,
} from "../access-provisioning/policy"

export const MIN_STARTING_PASSWORD_LENGTH = 16
export const DEFAULT_STARTING_PASSWORD_LENGTH = 20
export const DEFAULT_PLATFORM_URL = "https://plattform.tum-blockchain.com"
export const DEFAULT_MAILGUN_DOMAIN = "mg.tum-blockchain.com"
export const JOINER_WELCOME_SUBJECT = "Your TUM Blockchain Club account"

const UPPERCASE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ"
const LOWERCASE_CHARS = "abcdefghijkmnopqrstuvwxyz"
const DIGIT_CHARS = "23456789"
const ALL_PASSWORD_CHARS = `${UPPERCASE_CHARS}${LOWERCASE_CHARS}${DIGIT_CHARS}`

const CLUB_GROUP_EMAILS = new Set<string>(
  [
    GOOGLE_WORKSPACE_ALL_MEMBERS_GROUP,
    GOOGLE_WORKSPACE_BOARD_GROUP,
    ...Object.values(GOOGLE_WORKSPACE_DEPARTMENT_GROUPS),
  ].map((email) => email.trim().toLowerCase()),
)

export interface BuildJoinerWelcomeEmailInput {
  firstName: string
  clubEmail: string
  startingPassword: string
  platformUrl?: string
}

export interface SendJoinerWelcomeEmailInput {
  toEmail: string
  firstName: string
  clubEmail: string
  startingPassword: string
  replyTo: readonly string[]
  platformUrl?: string
  fetchFn?: typeof fetch
  env?: Record<string, string | undefined>
}

function pickRandomChar(charset: string): string {
  return charset[randomInt(0, charset.length)]
}

function normalizeEmailCandidate(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null
  }
  const normalized = value.trim().toLowerCase()
  if (!normalized || !normalized.includes("@") || /\s/.test(normalized)) {
    return null
  }
  return normalized
}

/**
 * Generates a cryptographic starting password using an unambiguous charset
 * (excluding `0`, `O`, `1`, `l`, `I`) guaranteed to include uppercase,
 * lowercase, and digit characters.
 */
export function generateStartingPassword(
  length: number = DEFAULT_STARTING_PASSWORD_LENGTH,
): string {
  if (!Number.isInteger(length) || length < MIN_STARTING_PASSWORD_LENGTH) {
    throw new RangeError(
      `Starting password length must be an integer >= ${MIN_STARTING_PASSWORD_LENGTH}`,
    )
  }

  const chars: string[] = [
    pickRandomChar(UPPERCASE_CHARS),
    pickRandomChar(LOWERCASE_CHARS),
    pickRandomChar(DIGIT_CHARS),
  ]

  for (let i = chars.length; i < length; i += 1) {
    chars.push(pickRandomChar(ALL_PASSWORD_CHARS))
  }

  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i + 1)
    const tmp = chars[i]
    chars[i] = chars[j]
    chars[j] = tmp
  }

  return chars.join("")
}

/**
 * Resolves individual club email addresses for active President, Vice
 * President, and Head of IT members so welcome email replies go to leaders
 * directly rather than group lists like `it@`.
 */
export function resolveLeadershipReplyTo(
  members: readonly PolicyMember[],
  fallbackEmail?: string | null,
): string[] {
  const leaders = new Set<string>()

  for (const member of members) {
    if (!canManageAccessProvisioning(member)) {
      continue
    }
    const candidate = normalizeEmailCandidate(
      member["TBC Email"]?.trim() || member.email,
    )
    if (!candidate || CLUB_GROUP_EMAILS.has(candidate)) {
      continue
    }
    leaders.add(candidate)
  }

  if (leaders.size > 0) {
    return Array.from(leaders).sort()
  }

  const fallback = normalizeEmailCandidate(fallbackEmail)
  if (fallback && !CLUB_GROUP_EMAILS.has(fallback)) {
    return [fallback]
  }

  return []
}

function encodeFormBody(entries: ReadonlyArray<readonly [string, string]>): string {
  if (typeof URLSearchParams === "function") {
    const form = new URLSearchParams()
    for (const [key, value] of entries) {
      form.append(key, value)
    }
    return form.toString()
  }
  return entries
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key).replace(/%20/g, "+")}=${encodeURIComponent(value).replace(/%20/g, "+")}`,
    )
    .join("&")
}

/**
 * Builds the plain-text sign-in instructions email for a new joiner.
 */
export function buildJoinerWelcomeEmail(
  input: BuildJoinerWelcomeEmailInput,
): { subject: string; text: string } {
  const firstName = input.firstName.replace(/[\r\n]+/g, " ").trim() || "there"
  const clubEmail = input.clubEmail.trim()
  const platformUrl = input.platformUrl?.trim() || DEFAULT_PLATFORM_URL

  const text = [
    `Hi ${firstName},`,
    "",
    "welcome to the TUM Blockchain Club! Your club account is ready.",
    "",
    `Address:            ${clubEmail}`,
    `Starting password:  ${input.startingPassword}`,
    "",
    "1. Go to https://accounts.google.com and sign in with the details above.",
    "2. Choose your own password when Google asks.",
    `3. Open the membership platform (${platformUrl}) and sign in with Google using your club address.`,
    "",
    "Further invitations, such as Tally, arrive in your new club inbox.",
    "Notion invitations go to your university email.",
    "",
    "Questions? Just reply to this email.",
  ].join("\n")

  return {
    subject: JOINER_WELCOME_SUBJECT,
    text,
  }
}

/**
 * Sends the plain-text joiner welcome email through Mailgun with open/click
 * tracking disabled and `Reply-To` pointed at active leadership. Never logs
 * or includes the starting password or email body in thrown errors.
 */
export async function sendJoinerWelcomeEmail(
  input: SendJoinerWelcomeEmailInput,
): Promise<{ messageId?: string }> {
  const env = input.env ?? process.env
  const apiKey = env.MAILGUN_API_KEY?.trim()
  if (!apiKey) {
    throw new Error("MAILGUN_API_KEY is not configured")
  }

  const domain = env.MAILGUN_DOMAIN?.trim() || DEFAULT_MAILGUN_DOMAIN
  const region = (env.MAILGUN_REGION?.trim() || "eu").toLowerCase()
  const baseUrl =
    region === "eu" ? "https://api.eu.mailgun.net" : "https://api.mailgun.net"

  const toEmail = input.toEmail.trim()
  if (!toEmail || /\s/.test(toEmail)) {
    throw new Error("Recipient email is required")
  }

  const replyToAddresses: string[] = []
  const seenReplyTo = new Set<string>()
  for (const rawAddress of input.replyTo) {
    const normalized = normalizeEmailCandidate(rawAddress)
    if (normalized && !seenReplyTo.has(normalized)) {
      seenReplyTo.add(normalized)
      replyToAddresses.push(normalized)
    }
  }

  const { subject, text } = buildJoinerWelcomeEmail({
    firstName: input.firstName,
    clubEmail: input.clubEmail,
    startingPassword: input.startingPassword,
    platformUrl: input.platformUrl,
  })

  const entries: Array<[string, string]> = [
    ["from", `TUM Blockchain Club <welcome@${domain}>`],
    ["to", toEmail],
    ["subject", subject],
    ["text", text],
    ["o:tracking", "no"],
    ["o:tracking-clicks", "no"],
    ["o:tracking-opens", "no"],
  ]
  if (replyToAddresses.length > 0) {
    entries.push(["h:Reply-To", replyToAddresses.join(", ")])
  }

  const auth = `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`
  const fetchImpl =
    input.fetchFn ?? (typeof fetch === "function" ? fetch : undefined)
  if (!fetchImpl) {
    throw new Error("Fetch implementation is not available")
  }
  const response = await fetchImpl(`${baseUrl}/v3/${domain}/messages`, {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: encodeFormBody(entries),
  })

  if (!response.ok) {
    throw new Error(`Mailgun rejected the message with status ${response.status}`)
  }

  try {
    const payload = (await response.json()) as { id?: unknown } | null
    if (
      payload &&
      typeof payload === "object" &&
      typeof payload.id === "string" &&
      payload.id.trim()
    ) {
      return { messageId: payload.id.trim() }
    }
  } catch {
    // Mailgun accepted the message (2xx); ignore unparseable response metadata.
  }

  return {}
}
