import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CAP_IDS, evaluateCaps } from '../lib/caps.js'
import { DEFAULT_POLICY } from '../lib/config.js'

function policy(patch = {}) {
  return { ...DEFAULT_POLICY, ...patch }
}

test('the default policy leaves every switch writable and enables what is documented', () => {
  const caps = evaluateCaps(policy(), false)
  for (const id of CAP_IDS) assert.equal(caps[id].canWrite, true, id)
  assert.deepEqual([...CAP_IDS], ['root', 'custom', 'global', 'nested', 'readme'])
  assert.equal(caps.root.value, true)
  assert.equal(caps.custom.value, false)
  assert.equal(caps.global.value, true)
  assert.equal(caps.nested.value, true)
  assert.equal(caps.readme.value, true)
  assert.equal(caps.readme.effective, true)
})

test('a sub-switch is refused while its parent is off, locked or not', () => {
  for (const locked of [false, true]) {
    const caps = evaluateCaps(policy({ nested: false }), locked)
    assert.equal(caps.nested.canWrite, true)
    assert.equal(caps.readme.canWrite, false)
    assert.deepEqual(caps.readme.why, { kind: 'parent-off', by: 'nested' })
    assert.equal(caps.readme.value, true, 'the stored intent survives')
    assert.equal(caps.readme.effective, false)
  }
})

test('creation-time switches lock after the first turn; session switches do not', () => {
  const caps = evaluateCaps(policy(), true)
  for (const id of ['root', 'custom', 'global']) {
    assert.equal(caps[id].canWrite, false, id)
    assert.deepEqual(caps[id].why, { kind: 'locked' })
  }
  for (const id of ['nested', 'readme']) {
    assert.equal(caps[id].canWrite, true, id)
    assert.equal(caps[id].why, null, id)
  }
})

test('why is non-null exactly when a write is refused', () => {
  const policies = [
    policy(),
    policy({ nested: false }),
    policy({ root: 'custom', file: 'CUSTOM.md' }),
    policy({ root: 'off', global: false }),
    policy({ nested: false, readme: false }),
  ]
  for (const value of policies) {
    for (const locked of [false, true]) {
      const caps = evaluateCaps(value, locked)
      for (const id of CAP_IDS) {
        assert.equal(caps[id].why !== null, !caps[id].canWrite, `${id} locked=${locked}`)
      }
    }
  }
})
