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
function directoryOf(displayPath) {
    const slash = displayPath.lastIndexOf('/');
    return slash === -1 ? '.' : displayPath.slice(0, slash);
}
function basenameOf(displayPath) {
    const slash = displayPath.lastIndexOf('/');
    return slash === -1 ? displayPath : displayPath.slice(slash + 1);
}
/**
 * Reconcile the visible nested scopes with this step's discovery result.
 * @param input - visible state, allowed candidates, and probe results.
 * @returns additions/replacements and removals.
 */
export function reconcileNested(input) {
    const allowed = new Set(input.allowed);
    const removals = [];
    for (const scope of input.visible.loaded.keys()) {
        if (input.visible.baselineScopes.has(scope))
            continue;
        if (!allowed.has(basenameOf(scope))) {
            removals.push(scope);
            continue;
        }
        const probed = input.probed.get(directoryOf(scope));
        if (probed !== undefined && !probed.some(file => file.displayPath === scope)) {
            removals.push(scope);
        }
    }
    const changes = [];
    for (const files of input.probed.values()) {
        for (const file of files) {
            const previous = input.visible.loaded.get(file.displayPath);
            if (previous?.digest === file.digest)
                continue;
            changes.push({ action: previous === undefined ? 'set' : 'replace', file });
        }
    }
    return { changes, removals };
}
