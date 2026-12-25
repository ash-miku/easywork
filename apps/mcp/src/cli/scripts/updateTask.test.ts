import { test } from 'node:test'
import assert from 'node:assert/strict'
import { updateTaskTool, type UpdateTaskDeps } from './updateTask'

const TASK_ID = '333333333333333333333333'

function makeDeps(overrides: Partial<UpdateTaskDeps> = {}): UpdateTaskDeps {
  let currentContent = '原始标题'
  let currentNote = '原始备注'
  return {
    getTaskDetail: async () => ({ result: [{ taskId: TASK_ID }] }),
    createRtfToken: async () => 'rtf-token-sample',
    updateTaskContent: async (taskId, content) => {
      currentContent = content
      return { taskId, content, updated: '2026-12-25T05:00:00.000Z' }
    },
    updateTaskNote: async (taskId, note) => {
      currentNote = note
      return { taskId, note, updated: '2026-12-25T05:00:01.000Z' }
    },
    getTaskContentAndNote: async (taskId) => ({
      taskId,
      content: currentContent,
      note: currentNote,
    }),
    ...overrides,
  }
}

test('tb_update_task：仅更新 content（不触发 note 更新与 createRtfToken）', async () => {
  let noteCalled = false
  let rtfCalled = false
  const res = await updateTaskTool(
    { tbId: 'PROJ-101', content: '  更新后的标题  ' },
    makeDeps({
      createRtfToken: async () => {
        rtfCalled = true
        return 'unused'
      },
      updateTaskNote: async () => {
        noteCalled = true
        return { taskId: TASK_ID, note: '' }
      },
    }),
  )

  assert.equal(noteCalled, false)
  assert.equal(rtfCalled, false)
  assert.deepEqual(res, {
    taskId: TASK_ID,
    tbId: 'PROJ-101',
    updatedFields: ['content'],
    content: '更新后的标题',
    note: '原始备注',
    updated: '2026-12-25T05:00:00.000Z',
    verified: true,
  })
})

test('tb_update_task：仅更新 note（自动生成 rtfValueToken 且不改 content）', async () => {
  let contentCalled = false
  let capturedScope = ''
  let capturedRtfToken: string | undefined
  const res = await updateTaskTool(
    { taskId: TASK_ID, note: '### 新背景\n- 条目 1' },
    makeDeps({
      updateTaskContent: async () => {
        contentCalled = true
        return { taskId: TASK_ID, content: '' }
      },
      createRtfToken: async (scope) => {
        capturedScope = scope
        return 'rtf-token-xyz'
      },
      updateTaskNote: async (taskId, note, opts) => {
        capturedRtfToken = opts?.rtfValueToken
        return { taskId, note, updated: '2026-12-25T05:01:00.000Z' }
      },
      getTaskContentAndNote: async (taskId) => ({
        taskId,
        content: '原始标题',
        note: '### 新背景\n- 条目 1',
      }),
    }),
  )

  assert.equal(contentCalled, false)
  assert.equal(capturedScope, `task:${TASK_ID}`)
  assert.equal(capturedRtfToken, 'rtf-token-xyz')
  assert.deepEqual(res, {
    taskId: TASK_ID,
    updatedFields: ['note'],
    content: '原始标题',
    note: '### 新背景\n- 条目 1',
    noteRenderMode: 'rtf',
    updated: '2026-12-25T05:01:00.000Z',
    verified: true,
  })
})

test('tb_update_task：同时更新 content 与 note 并回查校验通过', async () => {
  const res = await updateTaskTool(
    { tbId: 'PROJ-101', content: '新标题', note: '新描述' },
    makeDeps(),
  )

  assert.deepEqual(res, {
    taskId: TASK_ID,
    tbId: 'PROJ-101',
    updatedFields: ['content', 'note'],
    content: '新标题',
    note: '新描述',
    noteRenderMode: 'rtf',
    updated: '2026-12-25T05:00:01.000Z',
    verified: true,
  })
})

test('tb_update_task：note 传空串清空备注（不调用 createRtfToken）', async () => {
  let rtfCalled = false
  let capturedRtfToken: string | undefined
  const res = await updateTaskTool(
    { taskId: TASK_ID, note: '' },
    makeDeps({
      createRtfToken: async () => {
        rtfCalled = true
        return 'should-not-call'
      },
      updateTaskNote: async (taskId, note, opts) => {
        capturedRtfToken = opts?.rtfValueToken
        return { taskId, note }
      },
      getTaskContentAndNote: async (taskId) => ({
        taskId,
        content: '原始标题',
        note: '',
      }),
    }),
  )

  assert.equal(rtfCalled, false)
  assert.equal(capturedRtfToken, undefined)
  assert.equal(res.note, '')
  assert.equal(res.noteRenderMode, 'plain')
  assert.equal(res.verified, true)
})

test('tb_update_task：createRtfToken 失败时静默降级纯文本 note 提交', async () => {
  let capturedRtfToken: string | undefined
  const res = await updateTaskTool(
    { taskId: TASK_ID, note: '纯文本降级内容' },
    makeDeps({
      createRtfToken: async () => {
        throw new Error('rtf service unavailable')
      },
      updateTaskNote: async (taskId, note, opts) => {
        capturedRtfToken = opts?.rtfValueToken
        return { taskId, note }
      },
      getTaskContentAndNote: async (taskId) => ({
        taskId,
        content: '原始标题',
        note: '纯文本降级内容',
      }),
    }),
  )

  assert.equal(capturedRtfToken, undefined)
  assert.equal(res.noteRenderMode, 'plain')
  assert.equal(res.note, '纯文本降级内容')
  assert.equal(res.verified, true)
})

test('tb_update_task：参数校验失败时直接报错', async () => {
  await assert.rejects(
    () => updateTaskTool({ taskId: TASK_ID }, makeDeps()),
    /至少需要提供一个待更新字段/,
  )
  await assert.rejects(
    () => updateTaskTool({ taskId: TASK_ID, content: '   ' }, makeDeps()),
    /content 不能为空白/,
  )
  await assert.rejects(
    () => updateTaskTool({ content: '有效标题' }, makeDeps()),
    /必须提供 tbId 或 taskId 之一/,
  )
  await assert.rejects(
    () =>
      updateTaskTool(
        { tbId: 'PROJ-404', content: '有效标题' },
        makeDeps({ getTaskDetail: async () => ({ result: [] }) }),
      ),
    /按短编号 PROJ-404 未查到任务/,
  )
})

test('tb_update_task：标题成功但备注失败时明确提示部分更新状态', async () => {
  await assert.rejects(
    () =>
      updateTaskTool(
        { taskId: TASK_ID, content: '新标题', note: '新备注' },
        makeDeps({
          updateTaskNote: async () => {
            throw new Error('Teambition 修改任务备注失败 (403)：forbidden')
          },
        }),
      ),
    /任务标题已更新成功，但更新备注失败.*403/,
  )
})

test('tb_update_task：写后回查不一致时抛错', async () => {
  await assert.rejects(
    () =>
      updateTaskTool(
        { taskId: TASK_ID, content: '期望标题' },
        makeDeps({
          getTaskContentAndNote: async (taskId) => ({
            taskId,
            content: '旧标题',
            note: '原始备注',
          }),
        }),
      ),
    /修改任务标题后回查校验不一致/,
  )

  await assert.rejects(
    () =>
      updateTaskTool(
        { taskId: TASK_ID, note: '期望备注' },
        makeDeps({
          getTaskContentAndNote: async (taskId) => ({
            taskId,
            content: '原始标题',
            note: '旧备注',
          }),
        }),
      ),
    /修改任务备注后回查校验不一致/,
  )
})
