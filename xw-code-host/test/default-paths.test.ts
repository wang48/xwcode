import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { hostPath } from '../src/default-paths.ts'

test('uses the existing Host identity or token when upgrading', t => {
  const root = mkdtempSync(join(tmpdir(), 'xw-code-paths-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const suffix of ['', '-token']) {
    const current = join(root, '.xw-code-host' + suffix)
    const legacy = join(root, '.dsh-remote-host' + suffix)
    assert.equal(hostPath(root, suffix), current)
    writeFileSync(legacy, '')
    assert.equal(hostPath(root, suffix), legacy)
    writeFileSync(current, '')
    assert.equal(hostPath(root, suffix), current)
  }
})
