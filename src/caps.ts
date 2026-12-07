/**
 * Capability table: the single source for "may this session change it now".
 *
 * Every command surface (the `/instructions` handler and the Web chip through
 * the session projection) reads the same derived values, so a disabled control
 * and a rejected command can never disagree.
 *
 * Two independent axes decide writability:
 *
 * - `parent` is a structural prerequisite: the capability only means something
 *   while its ancestor is in force (README appending only exists while
 *   subdirectory discovery is on).
 * - `lockedAfterTurn` is a session-time fact: the creation-time policy is fixed
 *   once the first turn starts.
 *
 * A rejected write reports the blocking reason. `why` is non-null exactly when
 * `canWrite` is false, and a structural prerequisite is reported before the
 * lock so the reader sees the reason they can act on now.
 *
 * Back-filling touched directories is deliberately not a capability: it is a
 * one-shot command action, not a lasting mode.
 *
 * @module dsh-instructions-policy/caps
 */

import { ConfigError, type Policy } from './config.ts'

/** Every policy capability, in display order. */
export const CAP_IDS = ['root', 'custom', 'global', 'nested', 'readme'] as const

/** One policy capability. */
export type CapId = typeof CAP_IDS[number]

/** Why one capability cannot be written now. */
export type CapReason =
  | { readonly kind: 'parent-off'; readonly by: CapId }
  | { readonly kind: 'locked' }

/** Static description of one capability. */
export interface CapSpec {
  /** The user's intent, as a boolean; a tri-state policy field projects onto this. */
  readonly value: (policy: Policy) => boolean
  /** Ancestor that must be in force for this capability to mean anything. */
  readonly parent?: CapId
  /** Whether the capability is a creation-time fact rather than a session switch. */
  readonly lockedAfterTurn?: boolean
}

/**
 * The capability table.
 *
 * `custom` mirrors the `root: 'custom'` mode; it has no exclusion edge to
 * `root` because a mutual exclusion would make the only command that leaves
 * custom mode (`/instructions root default|off`) unauthorized. Both rows stay
 * writable while unlocked, and each one is a well-defined way to change mode.
 */
const CAPS: Readonly<Record<CapId, CapSpec>> = {
  root: { value: policy => policy.root === 'default', lockedAfterTurn: true },
  custom: { value: policy => policy.root === 'custom', lockedAfterTurn: true },
  global: { value: policy => policy.global, lockedAfterTurn: true },
  nested: { value: policy => policy.nested },
  readme: { parent: 'nested', value: policy => policy.readme },
}

/** Derived state of one capability for the current session. */
export interface CapState {
  /** The user's intent. */
  readonly value: boolean
  /** Every ancestor is in force. */
  readonly applicable: boolean
  /** The session-time lock does not apply to it. */
  readonly authorized: boolean
  /** Both axes allow a write. */
  readonly canWrite: boolean
  /** The value is in force in instruction loading. */
  readonly effective: boolean
  /** Why a write is refused, or null when it is allowed. */
  readonly why: CapReason | null
}

/** Derived state of every capability. */
export type CapStates = Readonly<Record<CapId, CapState>>

/**
 * Fail loudly when the table itself is malformed.
 *
 * A typo in `parent` would otherwise make one capability permanently inactive
 * without a diagnostic, so this runs at module load.
 * @throws ConfigError when a parent is unknown or the parent chain cycles.
 */
export function validateCaps(): void {
  for (const id of CAP_IDS) {
    const seen = new Set<CapId>()
    let parent = CAPS[id].parent
    while (parent !== undefined) {
      if (!Object.hasOwn(CAPS, parent)) {
        throw new ConfigError(`capability ${id} names an unknown parent: ${parent}`)
      }
      if (seen.has(parent)) {
        throw new ConfigError(`capability ${id} has a parent cycle through ${parent}`)
      }
      seen.add(parent)
      parent = CAPS[parent].parent
    }
  }
}

validateCaps()

/**
 * Find the nearest ancestor that is not in force.
 * @param id - capability to inspect.
 * @param policy - policy being evaluated.
 * @returns the blocking ancestor, or undefined when every ancestor is on.
 */
function blockingAncestor(id: CapId, policy: Policy): CapId | undefined {
  let parent = CAPS[id].parent
  while (parent !== undefined) {
    if (!CAPS[parent].value(policy)) return parent
    parent = CAPS[parent].parent
  }
  return undefined
}

/**
 * Derive every capability for one step.
 * @param policy - the session policy.
 * @param locked - whether a turn or step has started in this session.
 * @returns one derived state per capability.
 */
export function evaluateCaps(policy: Policy, locked: boolean): CapStates {
  const states = {} as Record<CapId, CapState>
  for (const id of CAP_IDS) {
    const spec = CAPS[id]
    const value = spec.value(policy)
    const blocker = blockingAncestor(id, policy)
    const applicable = blocker === undefined
    const authorized = !(locked && spec.lockedAfterTurn === true)
    const why: CapReason | null = !applicable
      ? { kind: 'parent-off', by: blocker ?? id }
      : !authorized ? { kind: 'locked' } : null
    states[id] = {
      value,
      applicable,
      authorized,
      canWrite: applicable && authorized,
      effective: value && applicable,
      why,
    }
  }
  return states
}
