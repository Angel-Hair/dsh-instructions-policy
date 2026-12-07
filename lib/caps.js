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
import { ConfigError } from "./config.js";
/** Every policy capability, in display order. */
export const CAP_IDS = ['root', 'custom', 'global', 'nested', 'readme'];
/**
 * The capability table.
 *
 * `custom` mirrors the `root: 'custom'` mode; it has no exclusion edge to
 * `root` because a mutual exclusion would make the only command that leaves
 * custom mode (`/instructions root default|off`) unauthorized. Both rows stay
 * writable while unlocked, and each one is a well-defined way to change mode.
 */
const CAPS = {
    root: { value: policy => policy.root === 'default', lockedAfterTurn: true },
    custom: { value: policy => policy.root === 'custom', lockedAfterTurn: true },
    global: { value: policy => policy.global, lockedAfterTurn: true },
    nested: { value: policy => policy.nested },
    readme: { parent: 'nested', value: policy => policy.readme },
};
/**
 * Fail loudly when the table itself is malformed.
 *
 * A typo in `parent` would otherwise make one capability permanently inactive
 * without a diagnostic, so this runs at module load.
 * @throws ConfigError when a parent is unknown or the parent chain cycles.
 */
export function validateCaps() {
    for (const id of CAP_IDS) {
        const seen = new Set();
        let parent = CAPS[id].parent;
        while (parent !== undefined) {
            if (!Object.hasOwn(CAPS, parent)) {
                throw new ConfigError(`capability ${id} names an unknown parent: ${parent}`);
            }
            if (seen.has(parent)) {
                throw new ConfigError(`capability ${id} has a parent cycle through ${parent}`);
            }
            seen.add(parent);
            parent = CAPS[parent].parent;
        }
    }
}
validateCaps();
/**
 * Find the nearest ancestor that is not in force.
 * @param id - capability to inspect.
 * @param policy - policy being evaluated.
 * @returns the blocking ancestor, or undefined when every ancestor is on.
 */
function blockingAncestor(id, policy) {
    let parent = CAPS[id].parent;
    while (parent !== undefined) {
        if (!CAPS[parent].value(policy))
            return parent;
        parent = CAPS[parent].parent;
    }
    return undefined;
}
/**
 * Derive every capability for one step.
 * @param policy - the session policy.
 * @param locked - whether a turn or step has started in this session.
 * @returns one derived state per capability.
 */
export function evaluateCaps(policy, locked) {
    const states = {};
    for (const id of CAP_IDS) {
        const spec = CAPS[id];
        const value = spec.value(policy);
        const blocker = blockingAncestor(id, policy);
        const applicable = blocker === undefined;
        const authorized = !(locked && spec.lockedAfterTurn === true);
        const why = !applicable
            ? { kind: 'parent-off', by: blocker ?? id }
            : !authorized ? { kind: 'locked' } : null;
        states[id] = {
            value,
            applicable,
            authorized,
            canWrite: applicable && authorized,
            effective: value && applicable,
            why,
        };
    }
    return states;
}
