import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { updateMergeRequest } from './updateMergeRequest'

const mockConfig = async () => ({
  API_BASE: 'http://gitlab.example.com/api/v4',
  TOKEN: 'test-token',
})

function makeResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

test('updateMergeRequest：按路径编码发送 PUT 请求并提取更新后的 MR 信息', async () => {
  let capturedUrl = ''
  let capturedInit: RequestInit | undefined
  const fetcher: typeof fetch = async (input, init) => {
    capturedUrl = String(input)
    capturedInit = init
    return makeResponse({
      iid: 101,
      project_id: 42,
      state: 'opened',
      title: 'fix: updated title',
      description: 'updated desc',
      source_branch: 'fix/demo',
      target_branch: 'main',
      assignee: { id: 50, name: 'Reviewer A', username: 'reviewer.a' },
      assignees: [{ id: 50, name: 'Reviewer A', username: 'reviewer.a' }],
      reviewers: [{ id: 19, name: 'Reviewer B', username: 'reviewer.b' }],
      squash: true,
      force_remove_source_branch: true,
      labels: ['bug', 'backend'],
      web_url: 'http://gitlab.example.com/org/repo/-/merge_requests/101',
    })
  }

  const res = await updateMergeRequest(
    'org/repo',
    101,
    {
      title: 'fix: updated title',
      description: 'updated desc',
      assignee_id: 50,
      reviewer_ids: [19],
      target_branch: 'main',
      squash: true,
      remove_source_branch: true,
      labels: 'bug,backend',
    },
    { getGitlabConfig: mockConfig, fetcher },
  )

  assert.equal(
    capturedUrl,
    'http://gitlab.example.com/api/v4/projects/org%2Frepo/merge_requests/101',
  )
  assert.equal(capturedInit?.method, 'PUT')
  assert.deepEqual(JSON.parse(String(capturedInit?.body)), {
    title: 'fix: updated title',
    description: 'updated desc',
    assignee_id: 50,
    reviewer_ids: [19],
    target_branch: 'main',
    squash: true,
    remove_source_branch: true,
    labels: 'bug,backend',
  })
  assert.deepEqual(res, {
    iid: 101,
    project_id: 42,
    state: 'opened',
    title: 'fix: updated title',
    target_branch: 'main',
    source_branch: 'fix/demo',
    description: 'updated desc',
    web_url: 'http://gitlab.example.com/org/repo/-/merge_requests/101',
    assignee: { id: 50, name: 'Reviewer A', username: 'reviewer.a' },
    assignees: [{ id: 50, name: 'Reviewer A', username: 'reviewer.a' }],
    reviewers: [{ id: 19, name: 'Reviewer B', username: 'reviewer.b' }],
    squash: true,
    remove_source_branch: true,
    labels: ['bug', 'backend'],
  })
})

test('updateMergeRequest：支持 assignee_id=0 取消指派与 state_event', async () => {
  let capturedBody: Record<string, unknown> = {}
  const fetcher: typeof fetch = async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
    return makeResponse({
      iid: 12,
      state: 'closed',
      title: 'chore: demo',
      source_branch: 'feat/a',
      target_branch: 'main',
      assignee: null,
      assignees: [],
    })
  }

  const res = await updateMergeRequest(
    54,
    12,
    { assignee_id: 0, state_event: 'close' },
    { getGitlabConfig: mockConfig, fetcher },
  )

  assert.deepEqual(capturedBody, { assignee_id: 0, state_event: 'close' })
  assert.equal(res.assignee, null)
  assert.equal(res.state, 'closed')
})

test('updateMergeRequest：空载荷、非法 iid 与 HTTP 错误均抛明确错误', async () => {
  await assert.rejects(
    () => updateMergeRequest('org/repo', 1, {}, { getGitlabConfig: mockConfig }),
    /至少需要提供一个待更新字段/,
  )
  await assert.rejects(
    () => updateMergeRequest('org/repo', 0, { title: 'a' }, { getGitlabConfig: mockConfig }),
    /mrIid 必须是正整数/,
  )
  const fetcher: typeof fetch = async () =>
    new Response('Forbidden', { status: 403, statusText: 'Forbidden' })
  await assert.rejects(
    () =>
      updateMergeRequest('org/repo', 5, { title: 'a' }, { getGitlabConfig: mockConfig, fetcher }),
    /更新 MR 失败：403/,
  )
})
