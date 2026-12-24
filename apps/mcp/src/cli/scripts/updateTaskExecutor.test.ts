import { test } from 'node:test'
import assert from 'node:assert/strict'
import { updateTaskExecutorTool, type UpdateTaskExecutorDeps } from './updateTaskExecutor'

const ME_ID = '5fbde34341cc7148e5ea3c01'
const BAOJIE_ID = '61c27e01bcd255272d50bab0'

function makeDeps(overrides: Partial<UpdateTaskExecutorDeps> = {}): UpdateTaskExecutorDeps {
  let currentExecutor: string | null = ME_ID
  return {
    getTaskDetail: async () => ({ result: [{ taskId: '6b2cbf172b6f2288a70bd9ed' }] }),
    getUserToken: () => ({ teambition: { userId: ME_ID } }),
    searchOrgMembers: async () => [],
    updateTaskExecutor: async (taskId, executorId) => {
      currentExecutor = executorId || null
      return { taskId, executorId: currentExecutor, updated: '2026-12-24T07:00:00.000Z' }
    },
    getTaskExecutor: async () => currentExecutor,
    ...overrides,
  }
}

test('tb_update_task_executor：tbId + executorId="me" 解析并回查校验通过', async () => {
  const res = await updateTaskExecutorTool({ tbId: 'OYUZ-1829', executorId: 'me' }, makeDeps())
  assert.deepEqual(res, {
    taskId: '6b2cbf172b6f2288a70bd9ed',
    tbId: 'OYUZ-1829',
    executorId: ME_ID,
    updated: '2026-12-24T07:00:00.000Z',
    verified: true,
  })
})

test('tb_update_task_executor：taskId + 空串清空执行人（未指派）', async () => {
  const res = await updateTaskExecutorTool(
    { taskId: '6b2cbf172b6f2288a70bd9ed', executorId: '' },
    makeDeps(),
  )
  assert.equal(res.executorId, null)
  assert.equal(res.verified, true)
})

test('tb_update_task_executor：传成员姓名自动解析并过滤停用同名账号', async () => {
  const res = await updateTaskExecutorTool(
    { taskId: '6b2cbf172b6f2288a70bd9ed', executorId: '鲍杰' },
    makeDeps({
      searchOrgMembers: async () => [
        { userId: '000000000000000000000001', name: '鲍杰', isDisabled: 1 },
        { userId: BAOJIE_ID, name: '鲍杰', title: '前端开发工程师', isDisabled: 0 },
      ],
    }),
  )
  assert.equal(res.executorId, BAOJIE_ID)
  assert.equal(res.executorName, '鲍杰')
  assert.equal(res.verified, true)
})

test('tb_update_task_executor：传 24 位 userId 不调用成员搜索', async () => {
  let searched = false
  const res = await updateTaskExecutorTool(
    { taskId: '6b2cbf172b6f2288a70bd9ed', executorId: BAOJIE_ID },
    makeDeps({
      searchOrgMembers: async () => {
        searched = true
        return []
      },
    }),
  )
  assert.equal(searched, false)
  assert.equal(res.executorId, BAOJIE_ID)
})

test('tb_update_task_executor：同名多活跃候选时报错并列出候选', async () => {
  await assert.rejects(
    () =>
      updateTaskExecutorTool(
        { taskId: '6b2cbf172b6f2288a70bd9ed', executorId: '张伟' },
        makeDeps({
          searchOrgMembers: async () => [
            { userId: 'aaaaaaaaaaaaaaaaaaaaaaaa', name: '张伟', title: '后端', isDisabled: 0 },
            { userId: 'bbbbbbbbbbbbbbbbbbbbbbbb', name: '张伟', title: '前端', isDisabled: 0 },
          ],
        }),
      ),
    /匹配到多个成员.*aaaaaaaaaaaaaaaaaaaaaaaa.*bbbbbbbbbbbbbbbbbbbbbbbb/,
  )
})

test('tb_update_task_executor：写后回查不一致时抛错', async () => {
  await assert.rejects(
    () =>
      updateTaskExecutorTool(
        { taskId: '6b2cbf172b6f2288a70bd9ed', executorId: BAOJIE_ID },
        makeDeps({
          getTaskExecutor: async () => ME_ID,
        }),
      ),
    /回查校验不一致/,
  )
})

test('tb_update_task_executor：未登录传 me / 缺任务标识时报错', async () => {
  await assert.rejects(
    () =>
      updateTaskExecutorTool(
        { taskId: '6b2cbf172b6f2288a70bd9ed', executorId: 'me' },
        makeDeps({ getUserToken: () => null }),
      ),
    /tb_login/,
  )
  await assert.rejects(
    () => updateTaskExecutorTool({ executorId: 'me' }, makeDeps()),
    /必须提供 tbId 或 taskId 之一/,
  )
})
