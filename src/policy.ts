/**
 * Session-scoped policy derived from the command log.
 *
 * A `/instructions` run is already a durable `command/run` / `command/done`
 * pair, so the policy is replayed from those declared events instead of a
 * private record: no undeclared event type ever enters the session log, and a
 * resumed session rebuilds the same policy.
 *
 * @module dsh-instructions-policy/policy
 */

import { applyInstructionsArgs } from './commands.ts'
import type { Policy } from './config.ts'
import type { SessionEvent } from './types.ts'

export { INSTRUCTIONS_COMMAND, applyInstructionsArgs } from './commands.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Replay successful `/instructions` runs recorded in one session log.
 * @param events - complete event log in sequence order.
 * @param base - policy defaults when no successful run exists.
 * @returns the replayed policy.
 */
export function replayPolicy(events: readonly SessionEvent[], base: Policy): Policy {
  let policy = { ...base }
  const pending = new Map<string, string | undefined>()
  for (const event of events) {
    if (event.type === 'command/run') {
      const data = isRecord(event.data) ? event.data : undefined
      if (data !== undefined
        && data['name'] === 'instructions'
        && typeof data['commandId'] === 'string') {
        pending.set(data['commandId'], typeof data['args'] === 'string' ? data['args'] : undefined)
      }
      continue
    }
    if (event.type !== 'command/done') continue
    const data = isRecord(event.data) ? event.data : undefined
    if (data === undefined || data['kind'] !== 'success') continue
    const id = data['commandId']
    if (typeof id !== 'string' || !pending.has(id)) continue
    const args = pending.get(id)
    pending.delete(id)
    const next = applyInstructionsArgs(policy, args)
    if (next !== undefined) policy = next
  }
  return policy
}
