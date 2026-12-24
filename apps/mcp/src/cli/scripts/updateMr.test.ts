import { test } from 'node:test'
import assert from 'node:assert/strict'
import { updateGitlabMr } from './updateMr'
import type { UpdateMergeRequestPayload, UpdatedMergeRequest } from '@easywork/gitlab'

function mockUpdated(overrides: Partial<UpdatedMergeRequest> = {}): UpdatedMergeRequest {
  return {
    iid: 101,
    state: 'opened',
    title: 'fix: demo',
    target_branch: 'main',
    source_branch: 'fix/demo',
    assignee: { id: 50, name: 'Reviewer A', username: 'reviewer.a' },
    ...overrides,
  }
}

test('updateGitlabMr：正确映射字段、规范化 labels 并透传 projectId 与 iid', async () => {
  let capturedPid: string | number = ''
  let capturedIid: string | number = 0
  let capturedPayload: UpdateMergeRequestPayload | undefined

  const res = await updateGitlabMr(
    {
      projectId: 'org/repo',
      iid: 101,
      title: ' fix: demo ',
      description: 'detail',
      assigneeId: 50,
      reviewerIds: [19, 20],
      targetBranch: 'release-1.0',
      squash: true,
      removeSourceBranch: false,
      labels: [' bug ', '', 'backend'],
      stateEvent: 'reopen',
    },
    {
      resolveProjectId: (p) => (p ? encodeURIComponent(String(p)) : '99'),
      updateMergeRequest: async (pid, iid, payload) => {
        capturedPid = pid
        capturedIid = iid
        capturedPayload = payload
        return mockUpdated()
      },
    },
  )

  assert.equal(capturedPid, 'org%2Frepo')
  assert.equal(capturedIid, 101)
  assert.deepEqual(capturedPayload, {
    title: 'fix: demo',
    description: 'detail',
    assignee_id: 50,
    reviewer_ids: [19, 20],
    target_branch: 'release-1.0',
    squash: true,
    remove_source_branch: false,
    labels: 'bug,backend',
    state_event: 'reopen',
  })
  assert.equal(res.iid, 101)
})

test('updateGitlabMr：支持 assigneeId=0 取消指派与空数组清空 labels', async () => {
  let capturedPayload: UpdateMergeRequestPayload | undefined
  await updateGitlabMr(
    { iid: 5, assigneeId: 0, labels: [] },
    {
      resolveProjectId: () => '54',
      updateMergeRequest: async (_pid, _iid, payload) => {
        capturedPayload = payload
        return mockUpdated({ iid: 5, assignee: null, labels: [] })
      },
    },
  )
  assert.deepEqual(capturedPayload, { assignee_id: 0, labels: '' })
})

test('updateGitlabMr：非法入参（缺更新字段、非法 iid、冲突 assignee 参数）直接抛错', async () => {
  await assert.rejects(() => updateGitlabMr({ iid: 1 }), /至少需要提供一个待更新字段/)
  await assert.rejects(() => updateGitlabMr({ iid: 0, title: 'x' }), /iid 必须是正整数/)
  await assert.rejects(
    () => updateGitlabMr({ iid: 1, assigneeId: 1, assigneeIds: [2] }),
    /不能同时传入/,
  )
  await assert.rejects(() => updateGitlabMr({ iid: 1, assigneeId: -1 }), /非负整数/)
  await assert.rejects(() => updateGitlabMr({ iid: 1, title: '   ' }), /不能为空白/)
})
