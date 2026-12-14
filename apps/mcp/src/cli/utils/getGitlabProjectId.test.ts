import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveOrEncodeGitlabProjectId } from './getGitlabProjectId'

test('resolveOrEncodeGitlabProjectId 优先使用显式传入的 projectId', () => {
  assert.equal(resolveOrEncodeGitlabProjectId('54'), '54')
  assert.equal(resolveOrEncodeGitlabProjectId(54), '54')
  assert.equal(
    resolveOrEncodeGitlabProjectId('execution-platform/package'),
    'execution-platform%2Fpackage',
  )
  assert.equal(
    resolveOrEncodeGitlabProjectId('execution-platform%2Fpackage'),
    'execution-platform%2Fpackage',
  )
})
