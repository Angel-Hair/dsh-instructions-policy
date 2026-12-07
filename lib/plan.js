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
import { baselineCandidateNames } from "./config.js";
import { descendantDirsBetween } from "./toolkit.js";
/**
 * Candidate names for subdirectory discovery.
 *
 * README candidates come first so the byte budget drops them before the
 * directory's own `AGENTS.md`/`CLAUDE.md`, matching the "broader first" rule.
 * @param config - resolved configuration.
 * @param caps - derived capabilities.
 * @returns ordered candidate names.
 */
export function nestedCandidateNames(config, caps) {
    return [
        ...caps.readme.effective ? config.readmeInstructionFileCandidates : [],
        ...baselineCandidateNames(config),
    ];
}
/**
 * Directories crossed by the filesystem tools since the previous step.
 * @param cwd - session working directory.
 * @param touchedPaths - file paths reported by `tools/result`.
 * @returns every directory strictly between cwd and each touched file.
 */
export function movedDirs(cwd, touchedPaths) {
    const dirs = new Set();
    for (const touched of touchedPaths) {
        for (const dir of descendantDirsBetween(cwd, touched))
            dirs.add(dir);
    }
    return [...dirs];
}
/**
 * Plan one step's subdirectory work.
 * @param input - configuration, capabilities, and the session's directory facts.
 * @returns the plan, or null when subdirectory discovery contributes nothing.
 */
export function planNested(input) {
    if (input.maxBytes <= 0 || !input.caps.nested.effective)
        return null;
    const dirs = new Set(input.moved);
    if (input.backfill)
        for (const dir of input.knownDirs)
            dirs.add(dir);
    return {
        dirs: [...dirs].sort(),
        candidates: nestedCandidateNames(input.config, input.caps),
    };
}
