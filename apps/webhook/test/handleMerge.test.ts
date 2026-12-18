import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  handleMerge,
  extractTask,
  resolveIcon,
  resolveNodeId,
  pickStatusNames,
  type TeambitionApi,
} from '../src/webhook/handleMerge'

const names = { defect: '已修复未打包', task: '开发完成' }
const note = 'MR 已合并，自动流转 [MR!1](http://gitlab/mr/1)'
const mrLink = '[MR!1](http://gitlab/mr/1)'
const noopLog = { info() {}, warn() {}, error() {} }

/** 构造 mock teambition 接口；icon 通过 searchScenarioFieldConfig 返回的配置体现。 */
const mockTb = ({
  icon = 'bug',
  sfcId = 'sfc-1',
  projectId = 'pid-1',
  executorId = 'exec-1',
  tfsId = null,
  nodes = [{ id: 'nid', name: '已修复未打包' }],
  throws,
}: {
  icon?: string
  sfcId?: string
  projectId?: string
  executorId?: string
  tfsId?: string | null
  nodes?: Array<{ id: string; name: string }>
  throws?: string
} = {}) => {
  const calls = {
    update: [] as Array<{ taskId: string; payload: unknown }>,
    comment: [] as Array<{ taskId: string; payload: unknown }>,
  }
  const teambition: TeambitionApi = {
    getTaskDetail: async () => {
      if (throws === 'detail') throw new Error('网络错误')
      return { result: [{ id: 'tid-1', taskId: 'tid-1', sfcId, projectId, executorId, tfsId }] }
    },
    searchScenarioFieldConfig: async () => ({
      result: [{ _id: sfcId, name: icon === 'bug' ? '缺陷' : '任务', icon }],
    }),
    listTaskTfs: async () => nodes,
    updateTaskTfs: async (taskId, payload) => {
      calls.update.push({ taskId, payload })
      return { ok: true }
    },
    addTaskComment: async (taskId, payload) => {
      calls.comment.push({ taskId, payload })
      return { ok: true }
    },
  }
  return { calls, teambition }
}

test('extractTask 从 result 取 taskId/sfcId/projectId/executorId/tfsId', () => {
  assert.deepEqual(
    extractTask({
      result: [
        {
          id: 't1',
          taskId: 't1',
          sfcId: 's1',
          projectId: 'p1',
          executorId: 'e1',
          tfsId: 'tfs1',
        },
      ],
    }),
    { taskId: 't1', sfcId: 's1', projectId: 'p1', executorId: 'e1', tfsId: 'tfs1' },
  )
})

test('extractTask 空/null 返回 null', () => {
  assert.equal(extractTask({ result: [] }), null)
  assert.equal(extractTask(null), null)
})

test('resolveIcon 按 sfcId 匹配 _id 得 icon', () => {
  const configs = {
    result: [
      { _id: 's1', name: '缺陷', icon: 'bug' },
      { _id: 's2', name: '任务', icon: 'task' },
    ],
  }
  assert.equal(resolveIcon('s1', configs), 'bug')
  assert.equal(resolveIcon('s2', configs), 'task')
  assert.equal(resolveIcon('sX', configs), null)
})

test('resolveNodeId 按名称匹配 id', () => {
  assert.equal(resolveNodeId([{ id: 'a', name: '已解决' }], '已解决'), 'a')
  assert.equal(resolveNodeId([{ id: 'a', name: '已解决' }], '不存在'), null)
})

// ── 单 ticket 自动流转 ──────────────────────────────────────

test('单 ticket 缺陷任务流转到 已修复未打包', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug' })
  const r = await handleMerge(['LTNQ-1'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.total, 1)
  assert.equal(r.success, 1)
  assert.deepEqual(r.failed, [])
  assert.equal(calls.update[0].taskId, 'tid-1')
  assert.equal((calls.update[0].payload as { tfsName: string }).tfsName, '已修复未打包')
  // 也留下了评论
  assert.equal(calls.comment.length, 1)
  assert.match(
    (calls.comment[0].payload as { content: string }).content,
    /\[MR!1\]\(.*\).*已合并，任务已自动流转/,
  )
})

test('单 ticket 任务类型流转到 开发完成', async () => {
  const { calls, teambition } = mockTb({ icon: 'task', nodes: [{ id: 'n', name: '开发完成' }] })
  const r = await handleMerge(['LTNQ-2'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.success, 1)
  assert.equal((calls.update[0].payload as { tfsName: string }).tfsName, '开发完成')
})

test('未知任务类型计入 failed', async () => {
  const { teambition } = mockTb({ icon: 'meeting' })
  const r = await handleMerge(['LTNQ-3'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.success, 0)
  assert.equal(r.failed.length, 1)
  assert.match(r.failed[0].reason, /无法确定目标状态/)
})

test('目标状态不在可用节点计入 failed', async () => {
  const { teambition } = mockTb({ icon: 'bug', nodes: [{ id: 'x', name: '修复中' }] })
  const r = await handleMerge(['LTNQ-4'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.failed.length, 1)
})

test('getTaskDetail 抛错计入 failed', async () => {
  const { teambition } = mockTb({ throws: 'detail' })
  const r = await handleMerge(['LTNQ-5'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.failed.length, 1)
  assert.match(r.failed[0].reason, /网络错误/)
})

test('空 tbIds 返回 total=0', async () => {
  const { teambition } = mockTb()
  const r = await handleMerge([], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.total, 0)
  assert.equal(r.success, 0)
})

// ── 已在目标状态跳过 ────────────────────────────────────────

test('任务已在目标状态时跳过流转', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug', tfsId: 'nid' })
  const r = await handleMerge(['LTNQ-1'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.success, 0)
  assert.equal(r.skipped, 1)
  assert.equal(calls.update.length, 0)
})

// ── 多 ticket 自动流转 ─────────────────────────────────────

test('多 ticket 全部自动流转状态并留评论', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug' })
  const r = await handleMerge(['LTNQ-1', 'LTNQ-2'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.total, 2)
  assert.equal(r.success, 2)
  assert.equal(calls.update.length, 2)
  assert.equal(calls.comment.length, 2)
  assert.equal((calls.update[0].payload as { tfsName: string }).tfsName, '已修复未打包')
  assert.equal((calls.update[1].payload as { tfsName: string }).tfsName, '已修复未打包')
  assert.match(
    (calls.comment[0].payload as { content: string }).content,
    /\[MR!1\]\(.*\).*已合并，任务已自动流转/,
  )
})

test('多 ticket 中任务已在目标状态时跳过流转', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug', tfsId: 'nid' })
  const r = await handleMerge(['LTNQ-1', 'LTNQ-2'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.skipped, 2)
  assert.equal(calls.update.length, 0)
  assert.equal(calls.comment.length, 0)
})

// ── 聚合门（同短编号全部 MR 合并后才流转） ─────────────────

test('聚合门：同短编号还有 open MR → 不流转，评论等待清单', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug' })
  const r = await handleMerge(['LTNQ-1'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
    listOpenMrs: async () => [
      { mrIid: 7, webUrl: 'http://gitlab/backend/-/merge_requests/7' },
      { mrIid: 9 },
    ],
  })
  assert.equal(r.total, 1)
  assert.equal(r.pending, 1)
  assert.equal(r.success, 0)
  assert.equal(calls.update.length, 0)
  assert.equal(calls.comment.length, 1)
  const content = (calls.comment[0].payload as { content: string }).content
  assert.match(content, /\[MR!1\]\(.*\)已合并；该任务还有 2 个关联 MR 待合并/)
  assert.match(content, /\[MR!7\]\(http:\/\/gitlab\/backend\/-\/merge_requests\/7\)/)
  assert.match(content, /- MR!9/)
})

test('聚合门：无 open MR → 正常流转', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug' })
  const r = await handleMerge(['LTNQ-1'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
    listOpenMrs: async () => [],
  })
  assert.equal(r.success, 1)
  assert.equal(r.pending, 0)
  assert.equal(calls.update.length, 1)
})

test('聚合门：查询失败 fail-open → 照常流转', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug' })
  const r = await handleMerge(['LTNQ-1'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
    listOpenMrs: async () => {
      throw new Error('gitlab down')
    },
  })
  assert.equal(r.success, 1)
  assert.equal(calls.update.length, 1)
})

test('聚合门：未注入时行为不变（单 MR 合并即流转）', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug' })
  const r = await handleMerge(['LTNQ-1'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.success, 1)
  assert.equal(r.pending, 0)
  assert.equal(calls.update.length, 1)
})

test('聚合门：多 ticket 部分等待部分流转', async () => {
  const { calls, teambition } = mockTb({ icon: 'bug' })
  const r = await handleMerge(['LTNQ-1', 'LTNQ-2'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
    listOpenMrs: async (tbId) => (tbId === 'LTNQ-1' ? [{ mrIid: 8 }] : []),
  })
  assert.equal(r.total, 2)
  assert.equal(r.pending, 1)
  assert.equal(r.success, 1)
  assert.equal(calls.update.length, 1)
  assert.equal(calls.comment.length, 2)
})

// ── 项目级 statusNames 覆盖 ────────────────────────────────

test('pickStatusNames 项目覆盖优先，未命中回退全局', () => {
  const global = { defect: '已修复未打包', task: '开发完成' }
  const byProject = { 'oyuz-pid': { task: '已完成' } }
  assert.deepEqual(pickStatusNames('oyuz-pid', global, byProject), {
    defect: '已修复未打包',
    task: '已完成',
  })
  assert.deepEqual(pickStatusNames('other-pid', global, byProject), global)
  assert.deepEqual(pickStatusNames(null, global, byProject), global)
  assert.deepEqual(pickStatusNames('oyuz-pid', global, undefined), global)
})

test('OYUZ 场景：项目覆盖后 task 流转到项目专属状态', async () => {
  // 全局 task→开发完成 不在 OYUZ 任务流中，覆盖为 已完成 后命中
  const { calls, teambition } = mockTb({
    icon: 'task',
    projectId: '6a4dc311389ccdef3cc7baac',
    nodes: [{ id: 'n-done', name: '已完成' }],
  })
  const r = await handleMerge(['OYUZ-1'], {
    teambition,
    statusNames: names,
    statusNamesByProject: { '6a4dc311389ccdef3cc7baac': { task: '已完成' } },
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.success, 1)
  assert.equal((calls.update[0].payload as { tfsName: string }).tfsName, '已完成')
  assert.equal((calls.update[0].payload as { taskflowstatusId: string }).taskflowstatusId, 'n-done')
})

test('OYUZ 场景：无项目覆盖时全局状态不在任务流，计入 failed', async () => {
  const { teambition } = mockTb({
    icon: 'task',
    projectId: '6a4dc311389ccdef3cc7baac',
    nodes: [{ id: 'n-done', name: '已完成' }],
  })
  const r = await handleMerge(['OYUZ-2'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.failed.length, 1)
  assert.match(r.failed[0].reason, /无法确定目标状态/)
})

test('项目覆盖只影响对应字段，其余回退全局', async () => {
  const { calls, teambition } = mockTb({
    icon: 'bug',
    projectId: '6a4dc311389ccdef3cc7baac',
    nodes: [{ id: 'nid', name: '已修复未打包' }],
  })
  const r = await handleMerge(['OYUZ-3'], {
    teambition,
    statusNames: names,
    statusNamesByProject: { '6a4dc311389ccdef3cc7baac': { task: '已完成' } },
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(r.success, 1)
  assert.equal((calls.update[0].payload as { tfsName: string }).tfsName, '已修复未打包')
})

// ── executorId 透传 ────────────────────────────────────────

test('executorId 从任务详情提取后透传给后续 API 调用', async () => {
  const observed: string[] = []
  const teambition: TeambitionApi = {
    getTaskDetail: async (_ids, opId) => {
      observed.push(`detail:${opId}`)
      return {
        result: [
          {
            id: 'tid',
            taskId: 'tid',
            sfcId: 's',
            projectId: 'p',
            executorId: 'exec-789',
            tfsId: null,
          },
        ],
      }
    },
    searchScenarioFieldConfig: async (_pid, opId) => {
      observed.push(`search:${opId}`)
      return { result: [{ _id: 's', icon: 'bug' }] }
    },
    listTaskTfs: async (_tid, opId) => {
      observed.push(`list:${opId}`)
      return [{ id: 'nid', name: '已修复未打包' }]
    },
    updateTaskTfs: async (_tid, _payload, opId) => {
      observed.push(`update:${opId}`)
      return { ok: true }
    },
    addTaskComment: async () => ({ ok: true }),
  }
  await handleMerge(['LTNQ-1'], {
    teambition,
    statusNames: names,
    tfsUpdateNote: note,
    mrLink,
    log: noopLog,
  })
  assert.equal(observed[0], 'detail:undefined', 'getTaskDetail 不带 operator')
  assert.ok(
    observed.slice(1).every((o) => o.endsWith('exec-789')),
    '后续调用传递 executorId',
  )
})
