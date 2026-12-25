import { test } from 'node:test'
import assert from 'node:assert/strict'
import { updateTaskContent, updateTaskNote, getTaskContentAndNote } from './updateTask'

test('updateTaskContent：修改标题并解析 code=200 返回结果', async () => {
  let capturedPath = ''
  let capturedOpts: Record<string, unknown> | undefined
  const res = await updateTaskContent('task-1', '  新任务标题  ', undefined, async (path, opts) => {
    capturedPath = path
    capturedOpts = opts as Record<string, unknown>
    return {
      code: 200,
      errorCode: '',
      errorMessage: '',
      result: {
        content: '新任务标题',
        updated: '2026-12-25T05:00:00.000Z',
      },
    }
  })

  assert.equal(capturedPath, '/v3/task/task-1/content')
  assert.equal(capturedOpts?.method, 'PUT')
  assert.deepEqual(capturedOpts?.body, { content: '新任务标题' })
  assert.deepEqual(res, {
    taskId: 'task-1',
    content: '新任务标题',
    updated: '2026-12-25T05:00:00.000Z',
  })
})

test('updateTaskContent：值未变更返回 code=204 时视为成功并标记 unchanged', async () => {
  const res = await updateTaskContent('task-1', '原标题', undefined, async () => ({
    code: 204,
    errorCode: '',
    errorMessage: '',
    result: null,
  }))

  assert.deepEqual(res, {
    taskId: 'task-1',
    content: '原标题',
    unchanged: true,
  })
})

test('updateTaskContent：空参或业务错误时抛明确错误', async () => {
  await assert.rejects(() => updateTaskContent('', '标题'), /taskId 不能为空/)
  await assert.rejects(() => updateTaskContent('task-1', '   '), /content 不能为空/)
  await assert.rejects(
    () =>
      updateTaskContent('task-1', '标题', undefined, async () => ({
        code: 403,
        errorCode: '00005',
        errorMessage: 'no permission',
        result: null,
      })),
    /00005.*no permission/,
  )
  await assert.rejects(
    () =>
      updateTaskContent('task-1', '标题', undefined, async () => ({
        code: 200,
        result: null,
      })),
    /返回缺少 result/,
  )
})

test('updateTaskNote：携带 rtfValueToken 时附带 renderMode=rtf 并解析返回', async () => {
  let capturedPath = ''
  let capturedOpts: Record<string, unknown> | undefined
  const res = await updateTaskNote(
    'task-1',
    '### 背景\n说明内容',
    { rtfValueToken: 'rtf-tok-123' },
    async (path, opts) => {
      capturedPath = path
      capturedOpts = opts as Record<string, unknown>
      return {
        code: 200,
        errorCode: '',
        errorMessage: '',
        result: {
          note: '### 背景\n说明内容',
          updated: '2026-12-25T05:01:00.000Z',
        },
      }
    },
  )

  assert.equal(capturedPath, '/v3/task/task-1/note')
  assert.equal(capturedOpts?.method, 'PUT')
  assert.deepEqual(capturedOpts?.body, {
    note: '### 背景\n说明内容',
    renderMode: 'rtf',
    rtfValueToken: 'rtf-tok-123',
  })
  assert.deepEqual(res, {
    taskId: 'task-1',
    note: '### 背景\n说明内容',
    updated: '2026-12-25T05:01:00.000Z',
  })
})

test('updateTaskNote：传空串清空备注与 code=204 幂等处理', async () => {
  const bodies: unknown[] = []
  const cleared = await updateTaskNote('task-1', '', undefined, async (_path, opts) => {
    bodies.push(opts?.body)
    return { code: 200, result: { note: null, updated: '2026-12-25T05:02:00.000Z' } }
  })
  const same = await updateTaskNote('task-1', '不变备注', undefined, async (_path, opts) => {
    bodies.push(opts?.body)
    return { code: 204, errorCode: '', errorMessage: '', result: null }
  })

  assert.deepEqual(bodies, [{ note: '' }, { note: '不变备注' }])
  assert.equal(cleared.note, '')
  assert.equal(same.unchanged, true)
  assert.equal(same.note, '不变备注')
})

test('updateTaskNote：非法参数与业务错误时抛明确错误', async () => {
  await assert.rejects(() => updateTaskNote('', 'abc'), /taskId 不能为空/)
  await assert.rejects(
    () => updateTaskNote('task-1', null as unknown as string),
    /note 不能为 null 或 undefined/,
  )
  await assert.rejects(
    () =>
      updateTaskNote('task-1', 'abc', undefined, async () => ({
        code: 403,
        errorCode: '00005',
        errorMessage: 'forbidden',
        result: null,
      })),
    /00005.*forbidden/,
  )
})

test('getTaskContentAndNote：正确读取标题与备注，空值归一化，未找到报错', async () => {
  const found = await getTaskContentAndNote('task-1', undefined, async (path) => {
    assert.equal(path, '/v3/task/query?taskId=task-1')
    return { code: 200, result: [{ taskId: 'task-1', content: '标题 A', note: '备注 B' }] }
  })
  assert.deepEqual(found, { taskId: 'task-1', content: '标题 A', note: '备注 B' })

  const nullable = await getTaskContentAndNote('task-1', undefined, async () => ({
    code: 200,
    result: [{ taskId: 'task-1', content: '标题 A', note: null }],
  }))
  assert.deepEqual(nullable, { taskId: 'task-1', content: '标题 A', note: '' })

  await assert.rejects(
    () => getTaskContentAndNote('missing', undefined, async () => ({ code: 200, result: [] })),
    /未查到任务/,
  )
})
