/**
 * Nested-scope reconciliation.
 *
 * One pure function owns "what should be visible in subdirectories". The model
 * fold (`state.ts`) remains the source of truth for what the session log says
 * the model already saw; this module only diffs that visible set against the
 * files discovered for this step.
 *
 * Two kinds of retraction fall out of the same rule set:
 *
 * - a scope whose file name is no longer allowed (subdirectory discovery off,
 *   README appending off) disappears without probing anything;
 * - a scope in a probed directory that the directory no longer holds disappears
 *   because it is absent from the probe result.
 *
 * @module dsh-instructions-policy/reconcile
 */

import type { NestedChange } from './render.ts'
import type { VisibleInstructions } from './state.ts'
import type { InstructionFile } from './toolkit.ts'

/** Inputs for one reconciliation pass. */
export interface NestedReconcileInput {
  /** Instruction files the model currently sees, folded from the session log. */
  readonly visible: VisibleInstructions
  /** Candidate names allowed in subdirectories right now. */
  readonly allowed: readonly string[]
  /** Discovery result per model-facing directory, for the directories probed this step. */
  readonly probed: ReadonlyMap<string, readonly InstructionFile[]>
}

/** Transitions one pass produces. */
export interface NestedReconcileResult {
  /** Additions and replacements that survived reconciliation. */
  readonly changes: NestedChange[]
  /** Scopes to retract, in visible order. */
  readonly removals: string[]
}

function directoryOf(displayPath: string): string {
  const slash = displayPath.lastIndexOf('/')
  return slash === -1 ? '.' : displayPath.slice(0, slash)
}

function basenameOf(displayPath: string): string {
  const slash = displayPath.lastIndexOf('/')
  return slash === -1 ? displayPath : displayPath.slice(slash + 1)
}

/**
 * Reconcile the visible nested scopes with this step's discovery result.
 * @param input - visible state, allowed candidates, and probe results.
 * @returns additions/replacements and removals.
 */
export function reconcileNested(input: NestedReconcileInput): NestedReconcileResult {
  const allowed = new Set(input.allowed)
  const removals: string[] = []

  for (const scope of input.visible.loaded.keys()) {
    if (input.visible.baselineScopes.has(scope)) continue
    if (!allowed.has(basenameOf(scope))) {
      removals.push(scope)
      continue
    }
    const probed = input.probed.get(directoryOf(scope))
    if (probed !== undefined && !probed.some(file => file.displayPath === scope)) {
      removals.push(scope)
    }
  }

  const changes: NestedChange[] = []
  for (const files of input.probed.values()) {
    for (const file of files) {
      const previous = input.visible.loaded.get(file.displayPath)
      if (previous?.digest === file.digest) continue
      changes.push({ action: previous === undefined ? 'set' : 'replace', file })
    }
  }

  return { changes, removals }
}
