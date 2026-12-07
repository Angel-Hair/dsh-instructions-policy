/**
 * Row configuration and policy normalization.
 *
 * Field names follow the shipped `@deepseek-ai/dsh-agent-instructions` row, so
 * a profile override written for the shipped plugin keeps its meaning after the
 * redirect. A misconfiguration fails at activation instead of silently changing
 * what the model sees.
 *
 * @module dsh-instructions-policy/config
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { LOCALE_MODES } from "./i18n.js";
import { resolveUserRoot, AGENTS_HOME_ENV, DSH_HOME_ENV } from "./toolkit.js";
/** Default byte budget for each instruction chain. */
export const DEFAULT_MAX_BYTES = 65_536;
/** Default per-file read cap. */
export const DEFAULT_MAX_SOURCE_BYTES = 1_048_576;
/** Directories that identify the project root while walking upward. */
export const DEFAULT_PROJECT_ROOT_MARKERS = ['.git'];
/** Base instruction file names loaded in every project directory. */
export const DEFAULT_INSTRUCTION_FILE_CANDIDATES = ['AGENTS.md', 'CLAUDE.md'];
/** Local overlay file names loaded after the base candidates. */
export const DEFAULT_LOCAL_INSTRUCTION_FILE_CANDIDATES = ['AGENTS.local.md', 'CLAUDE.local.md'];
/** Subdirectory-only candidates appended when the README switch is on. */
export const DEFAULT_README_INSTRUCTION_FILE_CANDIDATES = ['README.md'];
/** Policy used when a row omits one; also the fallback when a cached record predates a field. */
export const DEFAULT_POLICY = {
    root: 'default',
    file: null,
    global: true,
    nested: true,
    readme: true,
};
/** Raised when a row cannot be used as written. */
export class ConfigError extends Error {
    constructor(message) {
        super(`dsh-instructions-policy: ${message}`);
        this.name = 'ConfigError';
    }
}
/**
 * Merge the host row's defaults with the replaced row's own config.
 * The preset row wins where it speaks; the host row supplies the policy.
 * @param host - this bundle row's config.
 * @param row - the replaced preset row's config.
 * @returns merged config passed to the policy loader or projection.
 */
export function mergePolicyConfig(host, row) {
    return {
        ...(host ?? {}),
        ...(row ?? {}),
        policy: { ...(host?.policy ?? {}), ...(row?.policy ?? {}) },
    };
}
function requireString(value, field) {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new ConfigError(`\`${field}\` must be a non-empty string`);
    }
    return value.trim();
}
function optionalByteBudget(value, fallback) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new ConfigError('`maxBytes` must be a non-negative finite number');
    }
    return value;
}
function optionalPositiveNumber(value, field, fallback) {
    if (value === undefined)
        return fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new ConfigError(`\`${field}\` must be a positive finite number`);
    }
    return value;
}
function stringList(value, field, fallback) {
    if (value === undefined)
        return [...fallback];
    if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || item.trim().length === 0)) {
        throw new ConfigError(`\`${field}\` must be an array of non-empty strings`);
    }
    return [...value].map(item => item.trim());
}
/** Names that cannot be a same-directory candidate file. */
const RESERVED_CANDIDATE_NAMES = new Set(['', '.', '..']);
/**
 * Normalize one candidate list the way the shipped row does: only plain file
 * names in the target directory are meaningful. Unlike the shipped row, an
 * unusable name fails loudly instead of being filtered out silently.
 * @param value - raw row field.
 * @param field - field name used in the error message.
 * @param fallback - default list.
 * @returns normalized candidate names.
 * @throws ConfigError when a name cannot address a same-directory file.
 */
function candidateList(value, field, fallback) {
    const names = stringList(value, field, fallback);
    for (const name of names) {
        if (RESERVED_CANDIDATE_NAMES.has(name) || /[\\/]/.test(name)) {
            throw new ConfigError(`\`${field}\` entries must be same-directory file names, got "${name}"`);
        }
    }
    return names;
}
/**
 * Resolve row configuration into the runtime configuration.
 * @param raw - the preset row's `config`, or undefined when it omits one.
 * @returns normalized configuration.
 * @throws ConfigError when a field cannot be used.
 */
export function resolveConfig(raw) {
    const config = raw ?? {};
    const policyInput = config.policy ?? {};
    const root = policyInput.root ?? 'default';
    if (root !== 'default' && root !== 'custom' && root !== 'off') {
        throw new ConfigError('`policy.root` must be "default", "custom", or "off"');
    }
    const file = policyInput.file === undefined || policyInput.file === null
        ? null
        : requireString(policyInput.file, 'policy.file');
    if (root === 'custom' && file === null) {
        throw new ConfigError('`policy.file` is required when `policy.root` is "custom"');
    }
    const dshHome = resolveUserRoot(undefined, DSH_HOME_ENV, '.dsh');
    const agentsHome = resolveUserRoot(undefined, AGENTS_HOME_ENV, '.agents');
    const locale = config.locale ?? 'auto';
    if (!LOCALE_MODES.includes(locale)) {
        throw new ConfigError('`locale` must be "auto", "zh", or "en"');
    }
    return {
        policy: {
            root,
            file,
            global: policyInput.global ?? DEFAULT_POLICY.global,
            nested: policyInput.nested ?? DEFAULT_POLICY.nested,
            readme: policyInput.readme ?? DEFAULT_POLICY.readme,
        },
        locale: locale,
        maxBytes: optionalByteBudget(config.maxBytes, DEFAULT_MAX_BYTES),
        maxSourceBytes: optionalPositiveNumber(config.maxSourceBytes, 'maxSourceBytes', DEFAULT_MAX_SOURCE_BYTES),
        projectRootMarkers: stringList(config.projectRootMarkers, 'projectRootMarkers', DEFAULT_PROJECT_ROOT_MARKERS),
        instructionFileCandidates: candidateList(config.instructionFileCandidates, 'instructionFileCandidates', DEFAULT_INSTRUCTION_FILE_CANDIDATES),
        localInstructionFileCandidates: candidateList(config.localInstructionFileCandidates, 'localInstructionFileCandidates', DEFAULT_LOCAL_INSTRUCTION_FILE_CANDIDATES),
        readmeInstructionFileCandidates: candidateList(config.readmeInstructionFileCandidates, 'readmeInstructionFileCandidates', DEFAULT_README_INSTRUCTION_FILE_CANDIDATES),
        dshHome,
        agentsHome,
        dshHomeDisplay: homeLabel(dshHome, '.dsh', '~/.dsh', DSH_HOME_ENV),
        agentsHomeDisplay: homeLabel(agentsHome, '.agents', '~/.agents', AGENTS_HOME_ENV),
    };
}
/** The base candidates plus the local overlays, in load order. */
export function baselineCandidateNames(config) {
    return [...config.instructionFileCandidates, ...config.localInstructionFileCandidates];
}
function homeLabel(resolved, defaultDirectory, defaultLabel, envName) {
    // The default root is the OS home plus the directory name; the symbolic label
    // keeps absolute machine paths out of the prompt.
    return resolved === resolve(join(homedir(), defaultDirectory)) ? defaultLabel : `$${envName}`;
}
