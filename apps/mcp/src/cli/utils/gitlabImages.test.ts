import test from 'node:test'
import assert from 'node:assert/strict'
import { deriveProjectWebBase, resolveGitlabImageUrl } from './gitlabImages'

test('deriveProjectWebBase 优先从 MR web_url 推导，缺省回落 apiBase + projectId', () => {
  assert.equal(
    deriveProjectWebBase(
      'group%2Frepo',
      'https://gitlab.example.com/group/repo/-/merge_requests/42',
    ),
    'https://gitlab.example.com/group/repo',
  )
  assert.equal(
    deriveProjectWebBase(
      'execution-platform%2Ffrontend%2Fweb-ui',
      undefined,
      'https://yunqutech.gitlab.com/api/v4',
    ),
    'https://yunqutech.gitlab.com/execution-platform/frontend/web-ui',
  )
})

test('resolveGitlabImageUrl 解析 /uploads 相对路径与外链', () => {
  const base = 'https://yunqutech.gitlab.com/execution-platform/frontend/web-ui'
  assert.equal(
    resolveGitlabImageUrl('/uploads/abc123/shot.png', base),
    'https://yunqutech.gitlab.com/execution-platform/frontend/web-ui/uploads/abc123/shot.png',
  )
  assert.equal(
    resolveGitlabImageUrl('https://cdn.example.com/a.png', base),
    'https://cdn.example.com/a.png',
  )
})
