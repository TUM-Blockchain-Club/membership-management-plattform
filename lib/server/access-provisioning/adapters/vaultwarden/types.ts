import 'server-only'


export type VaultwardenFetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>

export type VaultwardenApiMode = "native" | "public"

export type VaultwardenMemberRole =
  | "owner"
  | "admin"
  | "user"
  | "manager"
  | "custom"

export type VaultwardenCollectionRole =
  | "member"
  | "read_only"
  | "manage"
  | "owner"

export interface VaultwardenCollectionAssignment {
  id: string
  readOnly: boolean
  hidePasswords: boolean
  manage: boolean
}

export interface VaultwardenPublicMember {
  id: string
  userId?: string | null
  name?: string | null
  email: string
  type: number
  status: number
  accessAll?: boolean
  externalId?: string | null
  resetPasswordEnrolled?: boolean
  twoFactorEnabled?: boolean
  collections?: Array<{
    id: string
    readOnly?: boolean
    hidePasswords?: boolean
    manage?: boolean
  }>
  groups?: string[]
  [key: string]: unknown
}

export interface VaultwardenPublicCollection {
  id: string
  externalId?: string | null
  name?: string | null
  groups?: Array<{
    id: string
    readOnly?: boolean
    hidePasswords?: boolean
    manage?: boolean
  }>
  [key: string]: unknown
}
