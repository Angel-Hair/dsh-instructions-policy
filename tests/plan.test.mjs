import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { evaluateCaps } from '../lib/caps.js'
import { DEFAULT_POLICY, resolveConfig } from '../lib/config.js'
import { movedDirs, nestedCandidateNames, planNested } from '../lib/plan.js'
import { reconcileNested } from '../lib/reconcile.js'

function capsOf(patch = {}, locked = false) {
  return evaluateCaps({ ...DEFAULT_POLICY, ...patch }, locked)
}

function file(displayPath, digest) {
  return {
    absolutePath: `/repo/${displayPath}`,
    displayPath,
    content: displayPath,
    digest,
    bytes: displayPath.length,
    chain: 'project',
  }
}

function visible(entries, baselineScopes = []) {
  return {
    baselineIdentity: undefined,
    baselineScopes: new Set(baselineScopes),
    loaded: new Map(entries.map(([scope, digest]) => [scope, { path: scope, digest }])),
  }
}

test('README candidates come first and only while the switch is effective', () => {
  const config = resolveConfig({})
  const on = nestedCandidateNames(config, capsOf())
  assert.deepEqual(on.slice(0, 3), ['README.md', 'AGENTS.md', 'CLAUDE.md'])
  assert.equal(on.at(-1), 'CLAUDE.local.md')

  const off = nestedCandidateNames(config, capsOf({ readme: false }))
  assert.equal(off.includes('README.md'), false)

  // Parent off: the child's effective value is false even if its intent is on.
  const parentOff = nestedCandidateNames(config, capsOf({ nested: false }))
  assert.equal(parentOff.includes('README.md'), false)
})

test('movedDirs reports the directories crossed below the working directory', () => {
  const cwd = resolve('/repo/sub')
  const dirs = movedDirs(cwd, [`${cwd}/deep/NOTE.md`, `${cwd}/NOTE.md`])
  assert.deepEqual(dirs, [resolve(`${cwd}/deep`)])
  assert.deepEqual(movedDirs(cwd, ['/elsewhere/file.md']), [])
})

test('planNested probes touched directories and, on backfill, every known directory', () => {
  const config = resolveConfig({})
  const cwd = resolve('/repo/sub')
  const moved = [resolve('/repo/sub/deep')]
  const knownDirs = new Set([resolve('/repo/sub/deep'), resolve('/repo/sub/other')])

  const steady = planNested({
    config,
    caps: capsOf(),
    moved,
    knownDirs,
    backfill: false,
    maxBytes: 100,
  })
  assert.deepEqual(steady.dirs, moved)

  const backfill = planNested({
    config,
    caps: capsOf(),
    moved: [],
    knownDirs,
    backfill: true,
    maxBytes: 100,
  })
  assert.deepEqual(backfill.dirs, [...knownDirs].sort())
})

test('planNested yields nothing when the layer or the budget is off', () => {
  const config = resolveConfig({})
  const cwd = resolve('/repo/sub')
  assert.equal(planNested({
    config, caps: capsOf({ nested: false }), moved: [cwd], knownDirs: new Set(), backfill: true, maxBytes: 100,
  }), null)
  assert.equal(planNested({
    config, caps: capsOf(), moved: [cwd], knownDirs: new Set(), backfill: false, maxBytes: 0,
  }), null)
})

test('a disallowed file name is retracted without probing its directory', () => {
  const result = reconcileNested({
    visible: visible([
      ['sub/deep/AGENTS.md', 'a'],
      ['sub/deep/README.md', 'r'],
    ]),
    allowed: ['AGENTS.md'],
    probed: new Map(),
  })
  assert.deepEqual(result.changes, [])
  assert.deepEqual(result.removals, ['sub/deep/README.md'])
})

test('a probed directory retracts files it no longer holds and keeps unprobed scopes', () => {
  const result = reconcileNested({
    visible: visible([
      ['sub/deep/AGENTS.md', 'a'],
      ['sub/other/AGENTS.md', 'b'],
    ]),
    allowed: ['AGENTS.md'],
    probed: new Map([['sub/deep', []]]),
  })
  assert.deepEqual(result.removals, ['sub/deep/AGENTS.md'])
  assert.deepEqual(result.changes, [])
})

test('discovery produces set and replace transitions and never touches baseline scopes', () => {
  const result = reconcileNested({
    visible: visible([
      ['sub/AGENTS.md', 'root'],
      ['sub/deep/AGENTS.md', 'old'],
    ], ['sub/AGENTS.md']),
    allowed: ['AGENTS.md', 'README.md'],
    probed: new Map([['sub/deep', [
      file('sub/deep/AGENTS.md', 'new'),
      file('sub/deep/README.md', 'r'),
    ]]]),
  })
  assert.deepEqual(result.removals, [])
  assert.deepEqual(result.changes.map(change => [change.action, change.file.displayPath]), [
    ['replace', 'sub/deep/AGENTS.md'],
    ['set', 'sub/deep/README.md'],
  ])
})

test('an unchanged digest produces no transition', () => {
  const result = reconcileNested({
    visible: visible([['sub/deep/AGENTS.md', 'same']]),
    allowed: ['AGENTS.md'],
    probed: new Map([['sub/deep', [file('sub/deep/AGENTS.md', 'same')]]]),
  })
  assert.deepEqual(result, { changes: [], removals: [] })
})
