import { test } from 'node:test'
import assert from 'node:assert/strict'
import { updateTaskExecutor, getTaskExecutor } from './updateTaskExecutor'

test('updateTaskExecutor：指派具体执行人并解析返回结果', async () => {
  let capturedPath = ''
  let capturedOpts: Record<string, unknown> | undefined
  const res = await updateTaskExecutor(
    'task-1',
    '5fbde34341cc7148e5ea3c01',
    undefined,
    async (path, opts) => {
      capturedPath = path
      capturedOpts = opts as Record<string, unknown>
      return {
        code: 200,
        errorCode: '',
        errorMessage: '',
        result: {
          executorId: '5fbde34341cc7148e5ea3c01',
          updated: '2026-12-24T06:58:20.024Z',
        },
      }
    },
  )

  assert.equal(capturedPath, '/v3/task/task-1/executor')
  assert.equal(capturedOpts?.method, 'PUT')
  assert.deepEqual(capturedOpts?.body, { executorId: '5fbde34341cc7148e5ea3c01' })
  assert.deepEqual(res, {
    taskId: 'task-1',
    executorId: '5fbde34341cc7148e5ea3c01',
    updated: '2026-12-24T06:58:20.024Z',
  })
})

test('updateTaskExecutor：传空串或 null 清空执行人', async () => {
  const bodies: unknown[] = []
  const r1 = await updateTaskExecutor('task-1', '', undefined, async (_path, opts) => {
    bodies.push(opts?.body)
    return { code: 200, result: { executorId: null, updated: '2026-12-24T06:58:00.000Z' } }
  })
  const r2 = await updateTaskExecutor('task-1', null, undefined, async (_path, opts) => {
    bodies.push(opts?.body)
    return { code: 200, result: { executorId: null } }
  })

  assert.deepEqual(bodies, [{ executorId: '' }, { executorId: '' }])
  assert.equal(r1.executorId, null)
  assert.equal(r2.executorId, null)
})

test('updateTaskExecutor：业务错误与缺少 taskId 时抛明确错误', async () => {
  await assert.rejects(() => updateTaskExecutor('', 'u-1'), /taskId 不能为空/)
  await assert.rejects(
    () =>
      updateTaskExecutor('task-1', 'u-1', undefined, async () => ({
        code: 403,
        errorCode: '00005',
        errorMessage: 'no permission',
        result: null,
      })),
    /00005.*no permission/,
  )
})

test('getTaskExecutor：正确读取已指派与未指派执行人', async () => {
  const assigned = await getTaskExecutor('task-1', undefined, async (path) => {
    assert.equal(path, '/v3/task/query?taskId=task-1')
    return { code: 200, result: [{ taskId: 'task-1', executorId: 'u-1' }] }
  })
  assert.equal(assigned, 'u-1')

  const unassigned = await getTaskExecutor('task-1', undefined, async () => ({
    code: 200,
    result: [{ taskId: 'task-1', executorId: null }],
  }))
  assert.equal(unassigned, null)

  await assert.rejects(
    () => getTaskExecutor('missing', undefined, async () => ({ code: 200, result: [] })),
    /未查到任务/,
  )
})
