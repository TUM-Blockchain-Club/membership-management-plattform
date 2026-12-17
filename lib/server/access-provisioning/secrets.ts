import 'server-only'

import { createClient } from "@supabase/supabase-js"
import type {
  AccessAdapter,
  SecretProvider,
  SecretRequirement,
} from "./types"

export const SECRET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,127}$/

export function isValidSecretName(name: string): boolean {
  return typeof name === "string" && SECRET_NAME_PATTERN.test(name)
}

export function secretNameToEnvVar(name: string): string {
  return `ACCESS_PROVISIONING_SECRET_${name
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase()}`
}

export class MissingSecretError extends Error {
  readonly secretName: string
  readonly envVar?: string

  constructor(secretName: string, envVar?: string, message?: string) {
    const fallbackHint = envVar ? ` (env: ${envVar})` : ""
    super(
      message ??
        `Missing required provisioning secret "${secretName}"${fallbackHint}`,
    )
    this.name = "MissingSecretError"
    this.secretName = secretName
    this.envVar = envVar
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export interface SupabaseRpcResult {
  data: unknown
  error: { message: string; code?: string } | null
}

export interface SupabaseRpcClient {
  rpc(
    fn: string,
    params?: Record<string, unknown>,
  ): PromiseLike<SupabaseRpcResult>
}

export interface SupabaseVaultSecretProviderOptions {
  rpcClient?: SupabaseRpcClient | null
  allowEnvFallback?: boolean
  env?: Record<string, string | undefined>
  cacheTtlMs?: number
  now?: () => number
}

export interface SecretValidationResult {
  ok: boolean
  missing: SecretRequirement[]
}

function assertValidSecretName(name: string): void {
  if (!isValidSecretName(name)) {
    throw new Error(
      `Invalid provisioning secret name "${name}": must match ${SECRET_NAME_PATTERN.source}`,
    )
  }
}

function readEnvFallback(
  env: Record<string, string | undefined>,
  name: string,
  envVar?: string,
): string | null {
  if (envVar) {
    const explicit = env[envVar]?.trim()
    if (explicit) {
      return explicit
    }
  }
  const derivedKey = secretNameToEnvVar(name)
  const derived = env[derivedKey]?.trim()
  return derived ? derived : null
}

export function createInMemorySecretProvider(
  initial: Record<string, string> = {},
): SecretProvider {
  const store = new Map<string, string>()

  for (const [name, value] of Object.entries(initial)) {
    assertValidSecretName(name)
    if (typeof value === "string" && value.trim().length > 0) {
      store.set(name, value)
    }
  }

  const getSecret = async (name: string): Promise<string | null> => {
    assertValidSecretName(name)
    const value = store.get(name)
    return typeof value === "string" && value.trim().length > 0 ? value : null
  }

  const requireSecret = async (
    name: string,
    envVar?: string,
  ): Promise<string> => {
    const value = await getSecret(name)
    if (value === null) {
      throw new MissingSecretError(name, envVar)
    }
    return value
  }

  const hasSecret = async (name: string): Promise<boolean> => {
    return (await getSecret(name)) !== null
  }

  return {
    getSecret,
    requireSecret,
    hasSecret,
  }
}

let cachedVaultClient: {
  cacheKey: string
  client: SupabaseRpcClient
} | null = null

/**
 * Returns a service-role Supabase client connected strictly to the dedicated,
 * isolated Access Provisioning Vault project (`ACCESS_VAULT_SUPABASE_URL` and
 * `ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`).
 *
 * Intentionally does NOT fall back to the main membership DB credentials
 * (`NEXT_PUBLIC_SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`).
 */
export function getAccessVaultAdminClient(
  env: Record<string, string | undefined> = process.env,
): SupabaseRpcClient | null {
  const vaultUrl = env.ACCESS_VAULT_SUPABASE_URL?.trim()
  const serviceRoleKey = env.ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY?.trim()

  if (!vaultUrl || !serviceRoleKey) {
    return null
  }

  const cacheKey = `${vaultUrl}::${serviceRoleKey}`
  if (env === process.env && cachedVaultClient?.cacheKey === cacheKey) {
    return cachedVaultClient.client
  }

  const client = createClient(vaultUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  }) as unknown as SupabaseRpcClient

  if (env === process.env) {
    cachedVaultClient = { cacheKey, client }
  }

  return client
}

export function createSupabaseVaultSecretProvider(
  options: SupabaseVaultSecretProviderOptions = {},
): SecretProvider {
  const hasInjectedClient = "rpcClient" in options
  const allowEnvFallback =
    options.allowEnvFallback ?? process.env.NODE_ENV !== "production"
  const env = options.env ?? process.env
  const cacheTtlMs = options.cacheTtlMs ?? 0
  const now = options.now ?? (() => Date.now())

  const cache = new Map<string, { value: string | null; expiresAt: number }>()

  const resolveClient = (): SupabaseRpcClient | null => {
    if (hasInjectedClient) {
      return options.rpcClient ?? null
    }
    return getAccessVaultAdminClient(env)
  }

  const getSecret = async (
    name: string,
    envVar?: string,
  ): Promise<string | null> => {
    assertValidSecretName(name)

    const cacheKey = `${name}::${envVar ?? ""}`
    if (cacheTtlMs > 0) {
      const cached = cache.get(cacheKey)
      if (cached && cached.expiresAt > now()) {
        return cached.value
      }
      if (cached) {
        cache.delete(cacheKey)
      }
    }

    const client = resolveClient()
    let resolved: string | null = null

    if (client) {
      const { data, error } = await client.rpc("get_provisioning_secret", {
        p_name: name,
      })

      if (error) {
        if (!allowEnvFallback) {
          throw new Error(
            `Failed to fetch provisioning secret "${name}" from Supabase Vault: ${error.message}`,
          )
        }
        resolved = readEnvFallback(env, name, envVar)
      } else if (typeof data === "string" && data.trim().length > 0) {
        resolved = data
      } else if (allowEnvFallback) {
        resolved = readEnvFallback(env, name, envVar)
      }
    } else {
      if (!allowEnvFallback) {
        throw new Error(
          `Supabase Vault client is unavailable while fetching provisioning secret "${name}"`,
        )
      }
      resolved = readEnvFallback(env, name, envVar)
    }

    if (cacheTtlMs > 0) {
      cache.set(cacheKey, {
        value: resolved,
        expiresAt: now() + cacheTtlMs,
      })
    }

    return resolved
  }

  const requireSecret = async (
    name: string,
    envVar?: string,
  ): Promise<string> => {
    const value = await getSecret(name, envVar)
    if (value === null) {
      throw new MissingSecretError(name, envVar)
    }
    return value
  }

  const hasSecret = async (name: string, envVar?: string): Promise<boolean> => {
    return (await getSecret(name, envVar)) !== null
  }

  return {
    getSecret,
    requireSecret,
    hasSecret,
  }
}

export async function validateAdapterSecrets(
  adapter: Pick<AccessAdapter, "requiredSecrets">,
  secrets: SecretProvider,
): Promise<SecretValidationResult> {
  const missing: SecretRequirement[] = []

  for (const requirement of adapter.requiredSecrets) {
    if (requirement.required === false) {
      continue
    }
    const present = await secrets.hasSecret(
      requirement.name,
      requirement.envVar,
    )
    if (!present) {
      missing.push(requirement)
    }
  }

  return {
    ok: missing.length === 0,
    missing,
  }
}
