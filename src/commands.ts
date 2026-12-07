/**
 * `/instructions` command grammar, shared by execution and replay.
 *
 * The handler and the log replay must agree on what an argument line means, so
 * parsing lives here once and both paths consume the same parsed value. The
 * parsed value carries the capability it writes: the handler checks `canWrite`
 * on it, while replay only applies the mutation because the log records
 * successful runs and nothing else.
 *
 * `nested on` and `readme on` accept an optional `backfill` modifier that forces
 * the known-directory re-check for the next step. The modifier is deliberately
 * not policy: its effect is the instruction message the next step produces,
 * which is already durable, so replay only needs the switch value.
 *
 * @module dsh-instructions-policy/commands
 */

import type { CapId } from './caps.ts'
import type { Policy } from './config.ts'
import { encodeAttachmentFile, parseAttachArgs, type AttachmentRef } from './toolkit.ts'

/** Command name owned by this plugin. */
export const INSTRUCTIONS_COMMAND = 'instructions'

/** Usage strings the parser can ask the caller to print. */
export type UsageKey =
  | 'usageShow'
  | 'usageRoot'
  | 'usageCustomRoot'
  | 'usageGlobal'
  | 'usageNested'
  | 'usageReadme'
  | 'usageAttach'

/** One parsed invocation. */
export type ParsedCommand =
  | { readonly kind: 'show' }
  | { readonly kind: 'set'; readonly cap: CapId; readonly next: Policy; readonly backfill?: true }
  | { readonly kind: 'attach'; readonly cap: 'custom'; readonly ref: AttachmentRef }
  | { readonly kind: 'error'; readonly usage: UsageKey }

function setCap(policy: Policy, cap: CapId, patch: Partial<Policy>, backfill?: true): ParsedCommand {
  const next = { ...policy, ...patch }
  return backfill === undefined ? { kind: 'set', cap, next } : { kind: 'set', cap, next, backfill }
}

/** Parse a plain `on|off` value. */
function onOff(value: string, usage: UsageKey): boolean | { error: UsageKey } {
  if (value === 'on') return true
  if (value === 'off') return false
  return { error: usage }
}

/**
 * Parse `on|off`, optionally followed by the one-shot `backfill` modifier.
 * @param value - everything after the verb.
 * @param usage - usage string to report for a malformed line.
 * @returns the switch value and backfill flag, or a usage error.
 */
function onOffBackfill(
  value: string,
  usage: UsageKey,
): { on: boolean; backfill?: true } | { error: UsageKey } {
  const [state, modifier, ...extra] = value.split(/\s+/)
  if (extra.length > 0) return { error: usage }
  if (state === 'off') {
    return modifier === undefined ? { on: false } : { error: usage }
  }
  if (state !== 'on') return { error: usage }
  if (modifier === undefined) return { on: true }
  if (modifier !== 'backfill') return { error: usage }
  return { on: true, backfill: true }
}

/**
 * Parse the arguments of one `/instructions` invocation.
 * @param args - the raw input after the command name, already trimmed.
 * @param policy - current policy, used to build the next one.
 * @returns the parsed invocation, never throwing on malformed input.
 */
export function parseInstructionsArgs(args: string, policy: Policy): ParsedCommand {
  const input = args.trim()
  if (input.length === 0) return { kind: 'show' }
  const [verb = '', ...rest] = input.split(/\s+/)
  const value = rest.join(' ')

  if (verb === 'show') return { kind: 'show' }

  if (verb === 'nested') {
    const parsed = onOffBackfill(value, 'usageNested')
    if ('error' in parsed) return { kind: 'error', usage: parsed.error }
    return setCap(policy, 'nested', { nested: parsed.on }, parsed.backfill)
  }
  if (verb === 'readme') {
    const parsed = onOffBackfill(value, 'usageReadme')
    if ('error' in parsed) return { kind: 'error', usage: parsed.error }
    return setCap(policy, 'readme', { readme: parsed.on }, parsed.backfill)
  }
  if (verb === 'global') {
    const parsed = onOff(value, 'usageGlobal')
    if (typeof parsed !== 'boolean') return { kind: 'error', usage: parsed.error }
    return setCap(policy, 'global', { global: parsed })
  }
  if (verb === 'root') {
    if (value.startsWith('attach ')) {
      const ref = parseAttachArgs(value.slice('attach '.length).trim())
      if (ref === undefined) return { kind: 'error', usage: 'usageAttach' }
      return { kind: 'attach', cap: 'custom', ref }
    }
    if (value === 'default') return setCap(policy, 'root', { root: 'default', file: null })
    if (value === 'off') return setCap(policy, 'root', { root: 'off', file: null })
    if (value.startsWith('custom ')) {
      const file = value.slice('custom '.length).trim()
      if (file.length === 0) return { kind: 'error', usage: 'usageCustomRoot' }
      return setCap(policy, 'custom', { root: 'custom', file })
    }
    return { kind: 'error', usage: 'usageRoot' }
  }
  return { kind: 'error', usage: 'usageShow' }
}

/**
 * Apply one logged argument line during policy replay.
 *
 * Replay never re-checks `canWrite` and never applies the one-shot modifier:
 * the log only contains runs the host already accepted, and a later session
 * switch must not rewrite history.
 * @param policy - policy before this invocation.
 * @param args - the recorded arguments, or undefined for a bare command.
 * @returns the next policy, or undefined when the line changes nothing.
 */
export function applyInstructionsArgs(policy: Policy, args: string | undefined): Policy | undefined {
  const parsed = parseInstructionsArgs(args ?? '', policy)
  if (parsed.kind === 'set') return parsed.next
  if (parsed.kind === 'attach') {
    return { ...policy, root: 'custom', file: encodeAttachmentFile(parsed.ref) }
  }
  return undefined
}
