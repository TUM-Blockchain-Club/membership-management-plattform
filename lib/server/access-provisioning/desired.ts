import 'server-only'

import type { PolicyMember } from "./policy"
import {
  evaluateEntitlementsFromStoredRules,
  loadAccessProvisioningState,
  type AccessProvisioningState,
  type SupabaseRulesClient,
} from "./rulesStore"
import { PITCH_ADAPTER_ID, PITCH_DERIVED_FROM } from "./adapters/pitch"
import type { AccessAdapter, AdapterId, DerivedAccess, DesiredEntitlement } from "./types"

interface DesiredAccessDependency {
  /** The platform whose access lives inside the host platform's account. */
  platformId: AdapterId
  /** The host role a member needs to keep that access. Never privileged. */
  role: string
}

/**
 * Access that lives inside another platform's account. Vercel is a Vaultwarden
 * collection, so everyone who should have Vercel must stay in the Vaultwarden
 * organization: the Vaultwarden diff treats them as wanted with role `user`
 * and never removes them.
 */
export const DESIRED_ACCESS_DEPENDENCIES: Readonly<
  Record<AdapterId, readonly DesiredAccessDependency[]>
> = {
  vaultwarden: [{ platformId: "vercel", role: "user" }],
}

/**
 * Platforms with no rules of their own: everyone with a role on the source platform gets
 * the derived role. Keep in step with each adapter's `derivedFrom` (a test checks).
 */
export const DERIVED_ACCESS: Readonly<Record<AdapterId, DerivedAccess>> = {
  [PITCH_ADAPTER_ID]: PITCH_DERIVED_FROM,
}

/** Platforms whose rules decide who should have `platformId`, itself first. */
export function platformsDecidingDesired(platformId: AdapterId): AdapterId[] {
  const derived = DERIVED_ACCESS[platformId]
  if (derived) return [platformId, derived.platformId]
  return [
    platformId,
    ...(DESIRED_ACCESS_DEPENDENCIES[platformId] ?? []).map((d) => d.platformId),
  ]
}

/** Platforms whose desired access changes when `platformId`'s rules change. */
export function platformsAffectedByRules(platformId: AdapterId): AdapterId[] {
  const hosts = Object.entries(DESIRED_ACCESS_DEPENDENCIES)
    .filter(([, deps]) => deps.some((d) => d.platformId === platformId))
    .map(([host]) => host)
  const derived = Object.entries(DERIVED_ACCESS)
    .filter(([, access]) => access.platformId === platformId)
    .map(([id]) => id)
  return [platformId, ...hosts, ...derived]
}

/**
 * Who should have access to a platform, from its own rules plus the access that
 * depends on it. A member's own rule wins; a dependency only adds members who are
 * otherwise not wanted. `state` must contain the rules of every platform from
 * `platformsDecidingDesired`.
 */
export function resolveDesiredEntitlements(
  members: readonly PolicyMember[],
  state: AccessProvisioningState,
  adapter: Pick<AccessAdapter, "id" | "identityKey">,
  options: { now?: () => Date } = {},
): DesiredEntitlement[] {
  const evaluate = (platformId: AdapterId) =>
    evaluateEntitlementsFromStoredRules(
      members,
      state.rules,
      state.grants,
      platformId,
      { identityKey: adapter.identityKey, now: options.now },
    )

  // A derived platform ignores its own rules and grants: it follows its source.
  const derived = DERIVED_ACCESS[adapter.id]
  if (derived) {
    const excepted = new Set((derived.exceptRoles ?? []).map((role) => role.trim().toUpperCase()))
    return evaluate(derived.platformId)
      .filter((entry) => !excepted.has(entry.targetRole.trim().toUpperCase()))
      .map((entry) => ({
      memberId: entry.memberId,
      email: entry.email,
      ...(entry.externalHandle ? { externalHandle: entry.externalHandle } : {}),
      targetRole: derived.role,
      metadata: { derivedFrom: derived.platformId },
    }))
  }

  const desired = evaluate(adapter.id)
  const dependencies = DESIRED_ACCESS_DEPENDENCIES[adapter.id] ?? []
  if (dependencies.length === 0) return desired

  const wanted = new Set(desired.map((entry) => entry.memberId))
  const merged = [...desired]
  for (const dependency of dependencies) {
    for (const entry of evaluate(dependency.platformId)) {
      if (wanted.has(entry.memberId)) continue
      wanted.add(entry.memberId)
      // The dependency's own metadata (its collection, its role) means nothing here.
      merged.push({
        memberId: entry.memberId,
        email: entry.email,
        ...(entry.externalHandle ? { externalHandle: entry.externalHandle } : {}),
        targetRole: dependency.role,
        metadata: { requiredBy: dependency.platformId },
      })
    }
  }
  return merged
}

/** Loads the enabled rules and active grants that decide who should have `platformId`. */
export async function loadDesiredAccessState(
  client: SupabaseRulesClient,
  platformId: AdapterId,
): Promise<AccessProvisioningState> {
  const states = await Promise.all(
    platformsDecidingDesired(platformId).map((id) =>
      loadAccessProvisioningState(client, id),
    ),
  )
  return {
    rules: states.flatMap((state) => state.rules),
    grants: states.flatMap((state) => state.grants),
  }
}
