import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTask } from './createTask'

test('createTask：组装有效字段并解析返回结果', async () => {
  let capturedPath = ''
  let capturedOpts: Record<string, unknown> | undefined
  const created = await createTask(
    {
      projectId: 'proj-1',
      content: '资产发现扫描为空',
      note: '**重现步骤**\n1. 点击扫描',
      rtfValueToken: 'rtf-tok-1',
      scenariofieldconfigId: 'sfc-bug',
      sprintId: 'sp-1',
      executorId: 'u-1',
      tagIds: ['tag-1'],
      priority: 1,
      customfields: [{ cfId: 'cf-1', value: [{ id: 'opt-1', title: '严重' }] }],
    },
    undefined,
    async (path, opts) => {
      capturedPath = path
      capturedOpts = opts as Record<string, unknown>
      return {
        code: 200,
        result: {
          taskId: 'task-99',
          uniqueId: 1728,
          projectId: 'proj-1',
          content: '资产发现扫描为空',
          sfcId: 'sfc-bug',
          sprintId: 'sp-1',
          executorId: 'u-1',
          tfsId: 'tfs-init',
          priority: 1,
          tagIds: ['tag-1'],
        },
      }
    },
  )

  assert.equal(capturedPath, '/v3/task/create')
  assert.equal(capturedOpts?.method, 'POST')
  assert.deepEqual(capturedOpts?.body, {
    projectId: 'proj-1',
    content: '资产发现扫描为空',
    note: '**重现步骤**\n1. 点击扫描',
    noteRenderMode: 'rtf',
    noteRtfValueToken: 'rtf-tok-1',
    scenariofieldconfigId: 'sfc-bug',
    sprintId: 'sp-1',
    executorId: 'u-1',
    tagIds: ['tag-1'],
    priority: 1,
    customfields: [{ cfId: 'cf-1', value: [{ id: 'opt-1', title: '严重' }] }],
  })
  assert.deepEqual(created, {
    taskId: 'task-99',
    uniqueId: 1728,
    projectId: 'proj-1',
    content: '资产发现扫描为空',
    sfcId: 'sfc-bug',
    sprintId: 'sp-1',
    executorId: 'u-1',
    tfsId: 'tfs-init',
    priority: 1,
    tagIds: ['tag-1'],
  })
})

test('createTask：HTTP 200 但返回 errorCode + result=null 时抛明确错误', async () => {
  await assert.rejects(
    () =>
      createTask({ projectId: 'proj-1', content: 'test' }, undefined, async () => ({
        code: 0,
        errorCode: '10002',
        errorMessage: 'Invalid parameter: project',
        result: null,
      })),
    /10002.*Invalid parameter: project/,
  )
})

test('createTask：缺少必填参数时本地直接校验失败', async () => {
  await assert.rejects(() => createTask({ projectId: '', content: 'x' }), /projectId 不能为空/)
  await assert.rejects(() => createTask({ projectId: 'p1', content: '  ' }), /content 不能为空/)
})
