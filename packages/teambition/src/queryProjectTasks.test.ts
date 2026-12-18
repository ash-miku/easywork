import { test } from 'node:test'
import assert from 'node:assert/strict'
import { queryProjectTasks } from './queryProjectTasks'

/** 构造 task/query 响应。 */
const page = (tasks: Record<string, unknown>[], nextPageToken = '') => ({
  code: 200,
  result: tasks,
  nextPageToken,
  totalSize: 42,
})

/** 构造原始任务。 */
const rawTask = (over: Record<string, unknown> = {}) => ({
  id: 't-1',
  uniqueId: 19995,
  content: '登录页白屏',
  priority: 1,
  isDone: false,
  sprintId: 'sp-1',
  sfcId: 'sfc-bug',
  tfsId: 'tfs-2',
  executorId: 'u-9',
  dueDate: '2026-12-20T00:00:00.000Z',
  created: '2026-12-01T00:00:00.000Z',
  ...over,
})

test('queryProjectTasks：TQL 进 q 参数，字段裁剪、脏数据丢弃', async () => {
  const paths: string[] = []
  const res = await queryProjectTasks(
    'p-1',
    { q: 'sprintId = sp-1 AND isDone = false' },
    async (path) => {
      paths.push(path)
      return page([rawTask(), { id: 't-2' }, { content: '缺 id' }])
    },
  )
  assert.equal(paths.length, 1)
  const url = new URL(`http://x${paths[0]}`)
  assert.equal(url.pathname, '/v3/project/p-1/task/query')
  assert.equal(url.searchParams.get('pageSize'), '100')
  assert.equal(url.searchParams.get('q'), 'sprintId = sp-1 AND isDone = false')
  assert.equal(url.searchParams.get('pageToken'), null)
  assert.deepEqual(res, {
    tasks: [
      {
        taskId: 't-1',
        uniqueId: '19995',
        content: '登录页白屏',
        priority: 1,
        isDone: false,
        sprintId: 'sp-1',
        sfcId: 'sfc-bug',
        tfsId: 'tfs-2',
        executorId: 'u-9',
        dueDate: '2026-12-20T00:00:00.000Z',
        created: '2026-12-01T00:00:00.000Z',
      },
    ],
    totalSize: 42,
    truncated: false,
  })
})

test('queryProjectTasks：taskId 字段优先于 id，isDone 兼容数字 1', async () => {
  const res = await queryProjectTasks('p-1', undefined, async () =>
    page([rawTask({ taskId: 'tt-9', id: 'ignored', isDone: 1 })]),
  )
  assert.equal(res.tasks[0].taskId, 'tt-9')
  assert.equal(res.tasks[0].isDone, true)
})

test('queryProjectTasks：nextPageToken 自动翻页并透传', async () => {
  const tokens: Array<string | null> = []
  await queryProjectTasks('p-1', undefined, async (path) => {
    const url = new URL(`http://x${path}`)
    tokens.push(url.searchParams.get('pageToken'))
    return page([rawTask({ id: `t-${tokens.length}` })], tokens.length === 1 ? 'tok-2' : '')
  })
  assert.deepEqual(tokens, [null, 'tok-2'])
})

test('queryProjectTasks：翻页触顶 → truncated', async () => {
  let calls = 0
  const res = await queryProjectTasks('p-1', { pageSize: 1 }, async () => {
    calls++
    return page([], 'tok-forever')
  })
  assert.equal(calls, 20)
  assert.equal(res.truncated, true)
})

test('queryProjectTasks：code 非 200 报错', async () => {
  await assert.rejects(
    () => queryProjectTasks('p-1', undefined, async () => ({ code: 403, errorMessage: '无权限' })),
    /code=403/,
  )
})

test('queryProjectTasks：缺省 q 不带 q 参数；projectId 空 refuse', async () => {
  const paths: string[] = []
  await queryProjectTasks('p-1', undefined, async (path) => {
    paths.push(path)
    return page([])
  })
  assert.ok(!paths[0].includes('q='))
  await assert.rejects(() => queryProjectTasks('', undefined, async () => page([])), /projectId/)
})
