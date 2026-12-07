/**
 * Subdirectory discovery plan.
 *
 * The plan answers two questions without touching the filesystem: which
 * directories this step must probe, and which candidate names are allowed
 * there. Both inputs are derived from the capability table, so a policy switch
 * never needs a matching `if` in the loader.
 *
 * @module dsh-instructions-policy/plan
 */

import type { CapStates } from './caps.ts'
import { baselineCandidateNames, type ResolvedConfig } from './config.ts'
import { descendantDirsBetween } from './toolkit.ts'

/** One step's subdirectory work. */
export interface NestedPlan {
  /** Absolute directories to discover, sorted for deterministic output. */
  readonly dirs: string[]
  /** Candidate file names allowed in those directories. */
  readonly candidates: string[]
}

/**
 * Candidate names for subdirectory discovery.
 *
 * README candidates come first so the byte budget drops them before the
 * directory's own `AGENTS.md`/`CLAUDE.md`, matching the "broader first" rule.
 * @param config - resolved configuration.
 * @param caps - derived capabilities.
 * @returns ordered candidate names.
 */
export function nestedCandidateNames(config: ResolvedConfig, caps: CapStates): string[] {
  return [
    ...caps.readme.effective ? config.readmeInstructionFileCandidates : [],
    ...baselineCandidateNames(config),
  ]
}

/**
 * Directories crossed by the filesystem tools since the previous step.
 * @param cwd - session working directory.
 * @param touchedPaths - file paths reported by `tools/result`.
 * @returns every directory strictly between cwd and each touched file.
 */
export function movedDirs(cwd: string, touchedPaths: readonly string[]): string[] {
  const dirs = new Set<string>()
  for (const touched of touchedPaths) {
    for (const dir of descendantDirsBetween(cwd, touched)) dirs.add(dir)
  }
  return [...dirs]
}

/** Inputs that decide one step's subdirectory plan. */
export interface NestedPlanInput {
  readonly config: ResolvedConfig
  readonly caps: CapStates
  /** Directories crossed since the previous step. */
  readonly moved: readonly string[]
  /** Every directory ever crossed in this session. */
  readonly knownDirs: ReadonlySet<string>
  /** Whether a one-shot command asked to re-check the known directories. */
  readonly backfill: boolean
  /** Byte budget; zero disables instruction loading completely. */
  readonly maxBytes: number
}

/**
 * Plan one step's subdirectory work.
 * @param input - configuration, capabilities, and the session's directory facts.
 * @returns the plan, or null when subdirectory discovery contributes nothing.
 */
export function planNested(input: NestedPlanInput): NestedPlan | null {
  if (input.maxBytes <= 0 || !input.caps.nested.effective) return null
  const dirs = new Set(input.moved)
  if (input.backfill) for (const dir of input.knownDirs) dirs.add(dir)
  return {
    dirs: [...dirs].sort(),
    candidates: nestedCandidateNames(input.config, input.caps),
  }
}
