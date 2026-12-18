import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  issuePersonalToken,
  verifyPersonalToken,
  revokePersonalTokens,
  listPersonalTokens,
} from '../src/personalTokens'

function withTempFile(fn: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'ewp-tokens-'))
  try {
    fn(join(dir, 'personal-tokens.json'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('issue → verify 往返：命中返回 user', () =>
  withTempFile((file) => {
    const { token } = issuePersonalToken('张三', file)
    assert.match(token, /^ewp_/)
    assert.deepEqual(verifyPersonalToken(token, file), { user: '张三' })
    assert.equal(listPersonalTokens(file).length, 1)
  }))

test('verify：错误 token / 非 ewp_ 前缀 / 空文件 → null', () =>
  withTempFile((file) => {
    issuePersonalToken('张三', file)
    assert.equal(verifyPersonalToken('ewp_wrong', file), null)
    assert.equal(verifyPersonalToken('not-a-token', file), null)
    assert.equal(verifyPersonalToken('', file), null)
  }))

test('revoke：按用户清空，吊销后 verify 为 null', () =>
  withTempFile((file) => {
    const { token: t1 } = issuePersonalToken('张三', file)
    issuePersonalToken('张三', file)
    issuePersonalToken('李四', file)
    assert.equal(revokePersonalTokens('张三', file), 2)
    assert.equal(verifyPersonalToken(t1, file), null)
    assert.deepEqual(
      verifyPersonalToken(listPersonalTokens(file)[0].tokenHash && 'nope', file),
      null,
    )
    assert.equal(listPersonalTokens(file).length, 1)
    assert.equal(listPersonalTokens(file)[0].user, '李四')
  }))

test('verify：存储文件损坏按无记录处理', () =>
  withTempFile((file) => {
    writeFileSync(file, 'not-json', 'utf8')
    const { token } = issuePersonalToken('张三', file)
    assert.deepEqual(verifyPersonalToken(token, file), { user: '张三' })
  }))
