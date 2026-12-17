import 'server-only'

import {
  ADAPTER_ID_PATTERN,
  isValidAdapterId,
  type AccessAdapter,
  type AdapterId,
  type AdapterMetadata,
} from "./types"

export interface AdapterRegistry {
  register(adapter: AccessAdapter): void
  get(id: AdapterId): AccessAdapter | undefined
  require(id: AdapterId): AccessAdapter
  has(id: AdapterId): boolean
  list(): AccessAdapter[]
  listMetadata(): AdapterMetadata[]
}

export function createAdapterRegistry(): AdapterRegistry {
  const adapters = new Map<AdapterId, AccessAdapter>()

  const register = (adapter: AccessAdapter): void => {
    if (!isValidAdapterId(adapter.id)) {
      throw new Error(
        `Invalid adapter id "${adapter.id}": must match ${ADAPTER_ID_PATTERN.source}`,
      )
    }
    if (adapters.has(adapter.id)) {
      throw new Error(
        `Access provisioning adapter "${adapter.id}" is already registered`,
      )
    }
    adapters.set(adapter.id, adapter)
  }

  const get = (id: AdapterId): AccessAdapter | undefined => {
    return adapters.get(id)
  }

  const require = (id: AdapterId): AccessAdapter => {
    const adapter = adapters.get(id)
    if (!adapter) {
      throw new Error(
        `Access provisioning adapter "${id}" is not registered`,
      )
    }
    return adapter
  }

  const has = (id: AdapterId): boolean => {
    return adapters.has(id)
  }

  const list = (): AccessAdapter[] => {
    return Array.from(adapters.values())
  }

  const listMetadata = (): AdapterMetadata[] => {
    return list().map((adapter) => ({
      id: adapter.id,
      displayName: adapter.displayName,
      mode: adapter.mode,
      identityKey: adapter.identityKey,
      requiredSecrets: [...adapter.requiredSecrets],
      capabilities: { ...adapter.capabilities },
      roles: adapter.roles.map((role) => ({ ...role })),
      ruleMetadataLists: [...(adapter.ruleMetadataLists ?? [])],
    }))
  }

  return {
    register,
    get,
    require,
    has,
    list,
    listMetadata,
  }
}
