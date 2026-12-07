/**
 * Workspace instruction policy for DeepSeek Harness.
 *
 * Replaces `@deepseek-ai/dsh-agent-instructions` inside one agent preset and
 * adds a policy layer: the project-root scope can be replaced by one configured
 * file, the user-global chain can be switched off, and subdirectory discovery
 * (with optional README appending) can be switched off. Everything else — the
 * `<system-reminder>` framing, per-chain byte budgets, change notification
 * labels — stays identical to the shipped plugin.
 *
 * Every step reconciles against the durable session log rather than against
 * private bookkeeping: what the model can see is what the log says it saw. The
 * policy switches are derived from the capability table, so this module never
 * branches on an individual switch.
 *
 * @module dsh-instructions-policy
 */

import { evaluateCaps, type CapState, type CapStates } from './caps.ts'
import { parseInstructionsArgs } from './commands.ts'
import { resolveConfig, type Policy, type RawConfig, type ResolvedConfig } from './config.ts'
import { discoverBaseline, discoverScope, findProjectRoot, projectDisplayPath } from './discovery.ts'
import { messagesFor, resolveCommandLocale, type Messages } from './i18n.ts'
import { planNested, movedDirs, type NestedPlan } from './plan.ts'
import { reconcileNested } from './reconcile.ts'
import { replayPolicy } from './policy.ts'
import { renderBaseline, renderNested, renderRemovals, type OfficialLoader } from './render.ts'
import {
  createSessionState,
  scanVisibleInstructions,
  syncVisibleInstructions,
  type SessionState,
  type VisibleInstructions,
} from './state.ts'
import {
  createInstructionMessage,
  displayFileValue,
  encodeAttachmentFile,
  filePathArgument,
  type AttachmentRef,
  type InstructionFile,
} from './toolkit.ts'
import type {
  Agent,
  AttachmentStoreLike,
  CommandInvocation,
  CommandResult,
  FileSystem,
  PluginContext,
  PreStepDecision,
  Session,
  UserMessage,
} from './types.ts'

/** Loader name of this plugin. */
export const name = 'instructions-policy'

/** Services this plugin waits for; `fs` is optional and read through `ctx.get`. */
export const inject = ['workingDirectory']

const FILE_TOOLS = new Set(['read', 'write', 'edit'])

function isReject(decision: PreStepDecision): decision is { readonly kind: 'reject' } {
  return decision.kind === 'reject'
}

interface InstructionChangeRecord {
  action: 'set' | 'replace' | 'remove'
  scope: string
  path: string
  digest?: string
}

/** Model-facing policy snapshot carried by every instruction message. */
function policyRecord(policy: Policy): Record<string, unknown> {
  return {
    root: policy.root,
    file: policy.file,
    global: policy.global,
    nested: policy.nested,
    readme: policy.readme,
  }
}

/** Durable source shared by every instruction message. */
function sourceRecord(policy: Policy, projectRoot: string): Record<string, unknown> {
  return {
    kind: 'agent-instructions',
    form: 'instructions',
    policy: policyRecord(policy),
    projectRoot,
  }
}

function baselineIdentity(options: {
  cwd: string
  projectRoot: string
  policy: Policy
  config: ResolvedConfig
}): string {
  return JSON.stringify({
    cwd: projectDisplayPath(options.projectRoot, options.cwd),
    projectRootMarkers: options.config.projectRootMarkers,
    instructionFileCandidates: options.config.instructionFileCandidates,
    localInstructionFileCandidates: options.config.localInstructionFileCandidates,
    policy: {
      root: options.policy.root,
      file: options.policy.file,
      global: options.policy.global,
    },
    maxBytes: options.config.maxBytes,
    maxSourceBytes: options.config.maxSourceBytes,
  })
}

function withCustomNotice(
  text: string | undefined,
  problem: { kind: 'missing' | 'outside'; file: string } | null,
  projectRoot: string,
): string | undefined {
  if (problem === null) return text
  // `root` names the project root, not the workspace: a file can be inside the
  // workspace and still outside the chain this policy governs.
  const reason = problem.kind === 'outside'
    ? `is outside the project root (\`${projectRoot}\`)`
    : 'was not found'
  const notice = `<system-reminder>\nConfigured root instruction file \`${problem.file}\` ${reason}, so no root instructions were loaded.\n</system-reminder>`
  return text === undefined ? notice : `${text}\n\n${notice}`
}

/** Read the session policy and lock state, replaying the command log only when it grew. */
function currentPolicy(session: Session, state: SessionState, config: ResolvedConfig): Policy {
  const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
  if (state.policy === undefined || events.length !== state.policySeq) {
    state.policySeq = events.length
    state.policy = replayPolicy(events, config.policy)
    state.locked = events.some(event => event.type === 'turn/start' || event.type === 'step/start')
  }
  return state.policy
}

/** Compose the messages a step should enter with. */
async function compose(
  ctx: PluginContext,
  config: ResolvedConfig,
  states: WeakMap<object, SessionState>,
  agent: Agent,
  signal: AbortSignal,
  official?: OfficialLoader,
): Promise<UserMessage[]> {
  const session = agent.session
  let state = states.get(session)
  if (state === undefined) {
    state = createSessionState()
    states.set(session, state)
  }
  // A one-shot back-fill belongs to the next compose only. Consume it before
  // any early return so a disabled budget or a missing service cannot leave it
  // armed for a later step.
  const backfill = state.pendingBackfill === true
  state.pendingBackfill = undefined
  if (config.maxBytes <= 0) return []
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) return []
  const fileSystem = ctx.get('fs')
  const policy = currentPolicy(session, state, config)
  const visible = syncVisibleInstructions(session, state)
  const caps = evaluateCaps(policy, state.locked)
  const effective = { ...config, policy }

  const cwd = await workingDirectory.ensure(agent, signal)
  const projectRoot = await findProjectRoot(cwd, config.projectRootMarkers, fileSystem, signal)
  const identity = baselineIdentity({ cwd, projectRoot, policy, config })
  const messages: UserMessage[] = []

  if (visible.baselineIdentity !== identity) {
    const material = await loadBaselineMaterial(
      effective, visible, cwd, projectRoot, fileSystem, ctx.get('attachments'), signal, official,
    )
    if (material !== undefined) {
      messages.push(buildBaselineMessage(material, policy, visible, identity, projectRoot))
    }
  }

  // Touched directories are recorded even while subdirectory discovery is off:
  // the re-check switch decides whether they are probed as soon as a switch
  // re-opens, and losing them would make that impossible.
  const touched = [...state.touched]
  state.touched.clear()
  const moved = movedDirs(cwd, touched)
  for (const dir of moved) state.knownDirs.add(dir)

  const plan = planNested({
    config,
    caps,
    moved,
    knownDirs: state.knownDirs,
    backfill,
    maxBytes: config.maxBytes,
  })
  messages.push(...await composeNested(effective, policy, plan, visible, projectRoot, fileSystem, signal))
  return messages
}

/** Baseline text plus the files the renderer actually carried. */
interface BaselineMaterial {
  body: string
  included: InstructionFile[]
}

/** Discover and render the baseline under the current policy. */
async function loadBaselineMaterial(
  config: ResolvedConfig,
  visible: VisibleInstructions,
  cwd: string,
  projectRoot: string,
  fileSystem: FileSystem | undefined,
  attachments: AttachmentStoreLike | undefined,
  signal: AbortSignal,
  official: OfficialLoader | undefined,
): Promise<BaselineMaterial | undefined> {
  const discovery = await discoverBaseline(config, cwd, projectRoot, fileSystem, signal, attachments)
  const rendered = renderBaseline(
    discovery.files, config.maxBytes, visible.baselineIdentity !== undefined, official,
  )
  const body = withCustomNotice(rendered?.text, discovery.customProblem, projectRoot)
  if (body === undefined) return undefined
  return { body, included: rendered?.included ?? [] }
}

/** Build a complete baseline message, recording every scope the text carries. */
function buildBaselineMessage(
  material: BaselineMaterial,
  policy: Policy,
  visible: VisibleInstructions,
  identity: string,
  projectRoot: string,
): UserMessage {
  // Only the files the rendered text actually carries may be recorded: the budget
  // can drop a whole file, and claiming it would make the log (and the chip) say
  // the model saw instructions it never received.
  const nextScopes = new Set(material.included.map(file => file.displayPath))
  const changes: InstructionChangeRecord[] = []
  for (const scope of visible.baselineScopes) {
    if (nextScopes.has(scope)) continue
    changes.push({ action: 'remove', scope, path: visible.loaded.get(scope)?.path ?? scope })
  }
  for (const file of material.included) {
    changes.push({
      action: visible.loaded.has(file.displayPath) ? 'replace' : 'set',
      scope: file.displayPath,
      path: file.displayPath,
      digest: file.digest,
    })
  }
  return createInstructionMessage(material.body, {
    ...sourceRecord(policy, projectRoot),
    baseline: true,
    baselineIdentity: identity,
    changes,
  })
}

/** Model-facing directory of one absolute directory, with `.` for the project root. */
function nestedDisplayDirectory(projectRoot: string, absoluteDir: string): string {
  const display = projectDisplayPath(projectRoot, absoluteDir)
  return display.length === 0 ? '.' : display
}

/**
 * Discover, reconcile, and render one step's subdirectory transitions.
 *
 * Discovery only runs when the plan allows it; reconciliation still runs with an
 * empty allowed set so that switching subdirectory discovery (or README
 * appending) off retracts the scopes it owns on the very next step.
 */
async function composeNested(
  config: ResolvedConfig,
  policy: Policy,
  plan: NestedPlan | null,
  visible: VisibleInstructions,
  projectRoot: string,
  fileSystem: FileSystem | undefined,
  signal: AbortSignal,
): Promise<UserMessage[]> {
  const probed = new Map<string, InstructionFile[]>()
  if (plan !== null) {
    for (const dir of plan.dirs) {
      const displayDir = nestedDisplayDirectory(projectRoot, dir)
      probed.set(displayDir, await discoverScope(config, dir, projectRoot, fileSystem, signal, plan.candidates))
    }
  }

  const { changes, removals } = reconcileNested({
    visible,
    allowed: plan?.candidates ?? [],
    probed,
  })

  const messages: UserMessage[] = []
  const source = sourceRecord(policy, projectRoot)
  const nested = renderNested(changes, config.maxBytes)
  if (nested !== undefined) {
    messages.push(createInstructionMessage(nested.text, {
      ...source,
      changes: nested.changes.map(change => ({
        action: change.action,
        scope: change.file.displayPath,
        path: change.file.displayPath,
        digest: change.file.digest,
      })),
    }))
  }
  const renderedRemovals = renderRemovals(removals, config.maxBytes)
  if (renderedRemovals !== undefined) {
    messages.push(createInstructionMessage(renderedRemovals.text, {
      ...source,
      changes: renderedRemovals.removed.map(path => ({ action: 'remove', scope: path, path })),
    }))
  }
  return messages
}

/** Human-readable policy summary, with optional resolved session details. */
function describePolicy(policy: Policy, locked: boolean, details: readonly string[], m: Messages): string {
  const rootValue = policy.root === 'custom'
    ? m.rootCustom(policy.file === null ? '' : displayFileValue(policy.file))
    : policy.root === 'off' ? m.rootOff : m.rootDefault
  const inactive = policy.nested ? '' : m.inactiveSuffix
  return [
    m.title,
    `${m.rootLabel}: ${rootValue}`,
    `${m.globalLabel}: ${policy.global ? m.on : m.off}`,
    `${m.nestedLabel}: ${policy.nested ? m.on : m.off}`,
    `${m.readmeLabel}: ${policy.readme ? m.on : m.off}${inactive}`,
    ...details,
    locked ? m.lockedNotice : m.changeHint,
  ].join('\n')
}

/**
 * Resolve the project root and the files the current policy loads.
 *
 * `/instructions show` is the only place that answers "which directory does
 * root mean" and "what is actually loaded", so the reader can see the project
 * root instead of inferring it from the label. The baseline render reports the
 * files the next baseline would carry; files already appended from subdirectories
 * are folded from the visible session log and listed with them.
 * @param ctx - plugin context carrying the working directory and filesystem.
 * @param config - resolved configuration.
 * @param policy - policy replayed for this session.
 * @param agent - agent whose session is read.
 * @param official - shipped renderer, when available.
 * @param m - command-result copy for the resolved locale.
 * @returns display lines, or none when the runtime cannot resolve them.
 */
async function describeSessionDetails(
  ctx: PluginContext,
  config: ResolvedConfig,
  policy: Policy,
  agent: Agent,
  official: OfficialLoader | undefined,
  m: Messages,
): Promise<string[]> {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) return []
  try {
    const cwd = await workingDirectory.ensure(agent)
    const fileSystem = ctx.get('fs')
    const projectRoot = await findProjectRoot(cwd, config.projectRootMarkers, fileSystem, undefined)
    const discovery = await discoverBaseline(
      { ...config, policy }, cwd, projectRoot, fileSystem, undefined, ctx.get('attachments'),
    )
    const rendered = config.maxBytes <= 0
      ? undefined
      : renderBaseline(discovery.files, config.maxBytes, false, official)
    const included = rendered?.included ?? []
    const includedPaths = new Set(included.map(file => file.displayPath))
    // Nested scopes are owned by the session log, not by fresh baseline discovery
    // below cwd. Include the ones the model currently sees so `files:` agrees
    // with the chip projection.
    const visible = scanVisibleInstructions(agent.session)
    const nestedLoaded = [...visible.loaded.keys()]
      .filter(scope => !visible.baselineScopes.has(scope) && !includedPaths.has(scope))
    const files = [...includedPaths, ...nestedLoaded]
    const lines = [m.projectRoot(projectRoot)]
    lines.push(m.files(files))
    if (config.maxBytes <= 0) {
      lines.push(m.budgetDisabled)
    } else {
      const excluded = discovery.files
        .filter(file => !includedPaths.has(file.displayPath))
        .map(file => file.displayPath)
      if (excluded.length > 0) lines.push(m.notLoaded(excluded))
    }
    if (discovery.customProblem !== null) {
      const kind = discovery.customProblem.kind === 'missing' ? m.problemMissing : m.problemOutside
      lines.push(`${m.rootFileProblemLabel}: ${discovery.customProblem.file} (${kind})`)
    }
    return lines
  } catch (error) {
    return [m.detailsUnavailable(error instanceof Error ? error.message : String(error))]
  }
}

/** Outcome of one attachment import: the replayable policy file, or the failure to report. */
type ImportOutcome = { readonly kind: 'imported'; readonly file: string } | CommandResult

/**
 * Validate one uploaded attachment and turn it into a replayable policy file.
 *
 * The file is not copied into the workspace: the policy names the durable
 * attachment, so discovery reads the stored bytes and a resumed session
 * re-derives the same policy from the command log.
 */
async function importAttachment(
  ctx: PluginContext,
  config: ResolvedConfig,
  ref: AttachmentRef,
  m: Messages,
): Promise<ImportOutcome> {
  const attachments = ctx.get('attachments')
  if (attachments === undefined) {
    return { kind: 'error', text: m.importUnavailable }
  }
  const extension = ref.name.slice(ref.name.lastIndexOf('.')).toLowerCase()
  if (!['.md', '.markdown', '.txt'].includes(extension)) {
    return { kind: 'error', text: m.unsupportedType }
  }
  if (ref.bytes > config.maxSourceBytes) {
    return { kind: 'error', text: m.exceedsSource }
  }
  try {
    const chunks: Uint8Array[] = []
    let total = 0
    for await (const chunk of attachments.readFileStream(ref)) {
      total += chunk.byteLength
      if (total > config.maxSourceBytes) {
        return { kind: 'error', text: m.exceedsSource }
      }
      chunks.push(chunk)
    }
    if (total !== ref.bytes) {
      return { kind: 'error', text: m.lengthMismatch }
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    if (text.includes('\u0000')) {
      return { kind: 'error', text: m.notText }
    }
    if (text.trim().length === 0) {
      return { kind: 'error', text: m.empty }
    }
    return { kind: 'imported', file: encodeAttachmentFile(ref) }
  } catch (error) {
    return { kind: 'error', text: m.importFailed(error instanceof Error ? error.message : String(error)) }
  }
}

/** Refusal text for one capability that cannot be written now. */
function blockedText(state: CapState, m: Messages): string | undefined {
  if (state.canWrite) return undefined
  return state.why?.kind === 'parent-off' ? m.parentOffError : m.lockedError
}

/** Handle one `/instructions` command. */
async function runInstructionsCommand(
  ctx: PluginContext,
  config: ResolvedConfig,
  invocation: CommandInvocation,
  states: WeakMap<object, SessionState>,
  official?: OfficialLoader,
): Promise<CommandResult> {
  // The command result is the only reader-facing text this plugin owns, so the
  // language follows the reader; model-visible frames stay English.
  const m = messagesFor(resolveCommandLocale(config.locale, { configEditor: ctx.get('configEditor') }))
  const session = invocation.agent.session
  let state = states.get(session)
  if (state === undefined) {
    state = createSessionState()
    states.set(session, state)
  }
  const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
  const current = replayPolicy(events, config.policy)
  // A turn or step already started: root/file/user-global are creation-time facts.
  const locked = events.some(event => event.type === 'turn/start' || event.type === 'step/start')
  const caps = evaluateCaps(current, locked)
  const parsed = parseInstructionsArgs(invocation.rawInput.trim(), current)
  if (parsed.kind === 'error') return { kind: 'error', text: m[parsed.usage] }

  if (parsed.kind === 'show') {
    const details = await describeSessionDetails(ctx, config, current, invocation.agent, official, m)
    return { kind: 'success', text: describePolicy(current, locked, details, m) }
  }

  const blocked = blockedText(caps[parsed.cap], m)
  if (blocked !== undefined) return { kind: 'error', text: blocked }

  if (parsed.kind === 'set') {
    // A one-shot modifier is not policy: it only arms the next compose.
    if (parsed.backfill === true) state.pendingBackfill = true
    const text = describePolicy(parsed.next, locked, [], m)
    return {
      kind: 'success',
      text: parsed.backfill === true ? `${text}\n${m.sweepBackfill}` : text,
    }
  }

  const imported = await importAttachment(ctx, config, parsed.ref, m)
  if (imported.kind !== 'imported') return imported
  return {
    kind: 'success',
    text: describePolicy({ ...current, root: 'custom', file: imported.file }, locked, [], m),
  }
}

/** Row fields that were renamed to the shipped names; their values are ignored. */
const LEGACY_FIELDS = ['candidates', 'localCandidates'] as const

/**
 * Install the policy loader.
 * @param ctx - plugin context.
 * @param raw - preset row configuration.
 * @param official - the running shipped loader, when its module was importable.
 * @throws when the row configuration cannot be used.
 */
export function apply(ctx: PluginContext, raw: RawConfig | undefined, official?: OfficialLoader): void {
  const rawRecord = raw as Record<string, unknown> | undefined
  if (rawRecord !== undefined) {
    for (const field of LEGACY_FIELDS) {
      if (Object.hasOwn(rawRecord, field)) {
        ctx.logger.warn(
          'instructions-policy: `%s` was renamed to the shipped field name and is ignored; use `instructionFileCandidates` / `localInstructionFileCandidates`',
          field,
        )
      }
    }
  }
  const config = resolveConfig(raw)
  const states = new WeakMap<object, SessionState>()

  const tails = new WeakMap<object, Promise<unknown>>()
  const serialize = <T>(session: object, task: () => Promise<T>): Promise<T> => {
    const previous = tails.get(session) ?? Promise.resolve()
    const next = previous.then(task, task)
    tails.set(session, next.then(() => undefined, () => undefined))
    return next
  }

  ctx.on('tools/result', (exec, result) => {
    if (result.isError === true) return
    if (!FILE_TOOLS.has(exec.name)) return
    const agent = exec.agent
    if (agent === undefined) return
    const path = filePathArgument(exec.arguments)
    if (path === undefined) return
    let state = states.get(agent.session)
    if (state === undefined) {
      state = createSessionState()
      states.set(agent.session, state)
    }
    state.touched.add(path)
  })

  ctx.on('agent/pre-step', async (payload, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (isReject(decision)) return decision
    // A first step with nothing to enter is a no-step turn: the shipped loader
    // keeps its context pending instead of turning the turn into a request.
    // Later steps still compose, so a compacted baseline is restored mid-turn.
    if (payload.step === 1 && decision.messages.length === 0) return decision
    let messages: UserMessage[]
    try {
      messages = await serialize(payload.agent.session, () => compose(ctx, config, states, payload.agent, payload.signal, official))
    } catch (error) {
      if (!payload.signal.aborted) ctx.logger.warn('instructions-policy: compose failed: %o', error)
      return decision
    }
    if (messages.length === 0) return decision
    const lastClaimed = decision.messages.findLastIndex(message => payload.messages.includes(message))
    const at = lastClaimed < 0 ? decision.messages.length : lastClaimed + 1
    return { ...decision, messages: decision.messages.toSpliced(at, 0, ...messages) }
  })

  const commands = ctx.get('commands')
  if (commands !== undefined) {
    ctx.effect?.(() => commands.register({
      name: 'instructions',
      description: "Show or change this session's AGENTS.md policy",
      // Without an advertised input, DSH treats this as a bare command and
      // executes it as soon as the composer sees the token, so
      // `/instructions root off` never becomes arguments. The hint is also the
      // composer's placeholder after the claimed command chip.
      input: { hint: 'show | root default|off|custom <path> | global on|off | nested on [backfill]|off | readme on [backfill]|off' },
      handler: (invocation) => runInstructionsCommand(ctx, config, invocation, states, official),
    }))
  }
}
