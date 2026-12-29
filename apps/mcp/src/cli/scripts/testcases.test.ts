import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listTestplansTool, type ListTestplansDeps } from './listTestplans'
import { getTestplanCasesTool, type GetTestplanCasesDeps } from './getTestplanCases'
import { updateTestcaseStatusTool, type UpdateTestcaseStatusDeps } from './updateTestcaseStatus'
import { addTestcaseCommentTool, type AddTestcaseCommentDeps } from './addTestcaseComment'
import { linkTestcaseDefectTool, type LinkTestcaseDefectDeps } from './linkTestcaseDefect'
import { createTestplanGroupTool, type CreateTestplanGroupDeps } from './createTestplanGroup'
import { createTestcaseTool, type CreateTestcaseDeps } from './createTestcase'
import type { TbProject, TbTestcase, TbTestcaseFlowStatus } from '@easywork/teambition'

const PROJECTS: TbProject[] = [
  { id: 'p-oyuz', name: '新 QueryX', uniqueIdPrefix: 'OYUZ', isArchived: false, isTemplate: false },
]

const FLOW_STATUSES: TbTestcaseFlowStatus[] = [
  { id: 'fs-review', name: '待评审' },
  { id: 'fs-run', name: '执行中' },
  { id: 'fs-pass', name: '已通过' },
  { id: 'fs-fail', name: '未通过' },
]

const SAMPLE_CASES: TbTestcase[] = [
  {
    id: 'tc-1',
    title: '角色列表分页',
    precondition: '已登录',
    steps: [{ desc: '进入角色管理', expected: '展示分页' }],
    priority: 1,
    flowstatusId: 'fs-review',
    executorId: 'u-me',
    isDone: false,
    module: '角色管理',
    group: '权限中心',
    groupPath: ['权限中心', '角色管理'],
    groupIds: ['g-1', 'g-2'],
  },
  {
    id: 'tc-2',
    title: '数据源连接测试',
    precondition: '',
    steps: [],
    priority: 0,
    flowstatusId: 'fs-pass',
    executorId: 'u-other',
    isDone: true,
    module: '数据源',
    group: '资产管理',
    groupPath: ['资产管理', '数据源'],
    groupIds: ['g-3', 'g-4'],
  },
]

test('listTestplansTool：按前缀解析项目并支持名称模糊过滤与 includeSuspended', async () => {
  let seenInclude: boolean | undefined
  const deps: ListTestplansDeps = {
    listUserJoinedProjectIds: async () => ['p-oyuz'],
    queryProjects: async () => PROJECTS,
    listTestplans: async (pid, opts) => {
      assert.equal(pid, 'p-oyuz')
      seenInclude = opts?.includeSuspended
      return [
        { id: 'tp-1', name: 'QueryX_v6.1.0 一轮研发测试', isSuspended: false },
        { id: 'tp-2', name: 'QueryX v6.0.0 研发自测', isSuspended: true },
      ]
    },
  }

  const res = await listTestplansTool(
    { projectId: 'oyuz', q: '6.1.0', includeSuspended: true },
    deps,
  )
  assert.equal(seenInclude, true)
  assert.equal(res.projectId, 'p-oyuz')
  assert.equal(res.count, 1)
  assert.equal(res.testplans[0]?.id, 'tp-1')
})

test('getTestplanCasesTool：支持 executorId=me、module、statuses、caseIds 过滤及 includeLinks=false/true', async () => {
  let linkCalls = 0
  const deps: GetTestplanCasesDeps = {
    listUserJoinedProjectIds: async () => ['p-oyuz'],
    queryProjects: async () => PROJECTS,
    getUserToken: () => ({ teambition: { userId: 'u-me' } }),
    listTestcaseFlowStatuses: async () => FLOW_STATUSES,
    queryTestplanTestcases: async () => ({
      testcases: SAMPLE_CASES,
      totalSize: 2,
      truncated: false,
    }),
    listTestcaseObjectLinks: async (tcId, pid) => {
      linkCalls++
      assert.equal(pid, 'p-oyuz')
      return [{ id: 'ol-1', linkedId: `bug-for-${tcId}`, linkedType: 'task' }]
    },
  }

  // includeLinks 默认 false 不触发 N+1
  const r1 = (await getTestplanCasesTool(
    {
      projectId: 'OYUZ',
      testplanId: 'tp-1',
      executorId: 'me',
      module: '角色',
      statuses: '待评审,执行中',
    },
    deps,
  )) as {
    count: number
    testcases: Array<{ id: string; flowStatusName?: string; objectLinks?: unknown[] }>
    statusFilter?: { matched: string[]; filteredOut: number }
  }
  assert.equal(linkCalls, 0)
  assert.equal(r1.count, 1)
  assert.equal(r1.testcases[0]?.id, 'tc-1')
  assert.equal(r1.testcases[0]?.flowStatusName, '待评审')
  assert.equal(r1.testcases[0]?.objectLinks, undefined)
  assert.deepEqual(r1.statusFilter?.matched, ['待评审', '执行中'])

  // includeLinks=true + caseIds 精确拉取
  const r2 = (await getTestplanCasesTool(
    {
      projectId: 'p-oyuz',
      testplanId: 'tp-1',
      caseIds: ['tc-2'],
      includeLinks: true,
    },
    deps,
  )) as {
    count: number
    testcases: Array<{ id: string; objectLinks?: Array<{ linkedId: string }> }>
  }
  assert.equal(linkCalls, 1)
  assert.equal(r2.count, 1)
  assert.equal(r2.testcases[0]?.objectLinks?.[0]?.linkedId, 'bug-for-tc-2')

  // 无效状态报错并列出可用项
  await assert.rejects(
    () =>
      getTestplanCasesTool(
        { projectId: 'p-oyuz', testplanId: 'tp-1', statuses: '不存在状态' },
        deps,
      ),
    /statuses 全部未命中.*待评审\(fs-review\)/,
  )
})

test('updateTestcaseStatusTool：list 模式只读返回状态；名称/ID 均可流转；非法状态报错', async () => {
  const updated: Array<{ pid: string; tpid: string; tcid: string; fsid: string }> = []
  const deps: UpdateTestcaseStatusDeps = {
    listUserJoinedProjectIds: async () => ['p-oyuz'],
    queryProjects: async () => PROJECTS,
    listTestcaseFlowStatuses: async () => FLOW_STATUSES,
    updateTestcaseFlowStatus: async (pid, tpid, tcid, fsid) => {
      updated.push({ pid, tpid, tcid, fsid })
      return { ok: true }
    },
  }

  const listRes = (await updateTestcaseStatusTool(
    { projectId: 'OYUZ', testplanId: 'tp-1', list: true },
    deps,
  )) as { list: boolean; statuses: TbTestcaseFlowStatus[] }
  assert.equal(listRes.list, true)
  assert.equal(listRes.statuses.length, 4)
  assert.equal(updated.length, 0)

  const okRes = (await updateTestcaseStatusTool(
    { projectId: 'OYUZ', testplanId: 'tp-1', testcaseId: 'tc-1', status: '未通过' },
    deps,
  )) as { flowStatusId: string; statusName: string }
  assert.equal(okRes.flowStatusId, 'fs-fail')
  assert.equal(okRes.statusName, '未通过')
  assert.deepEqual(updated[0], { pid: 'p-oyuz', tpid: 'tp-1', tcid: 'tc-1', fsid: 'fs-fail' })

  await assert.rejects(
    () =>
      updateTestcaseStatusTool(
        { projectId: 'OYUZ', testplanId: 'tp-1', testcaseId: 'tc-1', status: '随便状态' },
        deps,
      ),
    /无效；可用状态：待评审/,
  )
})

test('addTestcaseCommentTool：按前缀解析项目并提交纯文本评论', async () => {
  let seen: [string, string, string, string] | undefined
  const deps: AddTestcaseCommentDeps = {
    listUserJoinedProjectIds: async () => ['p-oyuz'],
    queryProjects: async () => PROJECTS,
    addTestcaseComment: async (pid, tpid, tcid, content) => {
      seen = [pid, tpid, tcid, content]
      return { id: 'cmt-1' }
    },
  }
  const res = (await addTestcaseCommentTool(
    { projectId: 'OYUZ', testplanId: 'tp-1', testcaseId: 'tc-1', content: '关联缺陷 OYUZ-1728' },
    deps,
  )) as { ok: boolean; projectId: string }
  assert.equal(res.ok, true)
  assert.equal(res.projectId, 'p-oyuz')
  assert.deepEqual(seen, ['p-oyuz', 'tp-1', 'tc-1', '关联缺陷 OYUZ-1728'])
})

test('linkTestcaseDefectTool：支持 tbId 短编号解析并透传降级 warning', async () => {
  const deps: LinkTestcaseDefectDeps = {
    listUserJoinedProjectIds: async () => ['p-oyuz'],
    queryProjects: async () => PROJECTS,
    getTaskDetail: async (shortIds) => {
      assert.equal(shortIds, 'OYUZ-1728')
      return { result: [{ taskId: 'task-1728' }] }
    },
    linkTestcaseToTask: async (params) => {
      assert.deepEqual(params, {
        projectId: 'p-oyuz',
        testplanId: 'tp-1',
        testcaseId: 'tc-1',
        taskId: 'task-1728',
      })
      return {
        linkMethod: 'task_objectlink_fallback',
        objectlinkId: 'ol-fb-1',
        fallbackReason: 'code=403, errorCode=00005',
      }
    },
  }

  const res = (await linkTestcaseDefectTool(
    { projectId: 'OYUZ', testplanId: 'tp-1', testcaseId: 'tc-1', tbId: 'OYUZ-1728' },
    deps,
  )) as { linkMethod: string; taskId: string; warning?: string }
  assert.equal(res.taskId, 'task-1728')
  assert.equal(res.linkMethod, 'task_objectlink_fallback')
  assert.match(res.warning ?? '', /tb_add_testcase_comment/)
})

test('createTestplanGroupTool：默认幂等复用同父级同名分组，不存在时创建', async () => {
  let createCalls = 0
  const deps: CreateTestplanGroupDeps = {
    listUserJoinedProjectIds: async () => ['p-oyuz'],
    queryProjects: async () => PROJECTS,
    getTestplanGroups: async () => ({
      groups: [
        { id: 'g-root', name: '未分组的用例', ancestorIds: [], isRoot: true },
        { id: 'g-1', name: '01_采集基准', ancestorIds: [], isRoot: false },
        { id: 'g-2', name: '空库冷建', ancestorIds: ['g-1'], isRoot: false },
      ],
      groupMap: new Map(),
      pathById: new Map(),
    }),
    createTestplanGroup: async (_pid, _tpid, payload) => {
      createCalls++
      return {
        id: 'g-new',
        name: payload.name,
        ancestorIds: payload.parentId ? [payload.parentId] : [],
        isRoot: false,
      }
    },
  }

  const reused = await createTestplanGroupTool(
    { projectId: 'OYUZ', testplanId: 'tp-1', name: '空库冷建', parentId: 'g-1' },
    deps,
  )
  assert.equal(reused.reused, true)
  assert.equal(reused.group.id, 'g-2')
  assert.equal(createCalls, 0)

  const created = await createTestplanGroupTool(
    { projectId: 'OYUZ', testplanId: 'tp-1', name: '存量刷新', parentId: 'g-1' },
    deps,
  )
  assert.equal(created.reused, false)
  assert.equal(created.group.id, 'g-new')
  assert.equal(createCalls, 1)
})

test('createTestcaseTool：支持 P0~P3 优先级解析与 executorId=me 自动解析', async () => {
  let seenPayload: unknown
  const deps: CreateTestcaseDeps = {
    listUserJoinedProjectIds: async () => ['p-oyuz'],
    queryProjects: async () => PROJECTS,
    getUserToken: () => ({ teambition: { userId: 'u-me' } }),
    createTestcase: async (pid, payload) => {
      assert.equal(pid, 'p-oyuz')
      seenPayload = payload
      return { id: 'tc-created', title: payload.title, testplanId: payload.testplanId }
    },
  }

  const res = await createTestcaseTool(
    {
      projectId: 'OYUZ',
      testplanId: 'tp-1',
      commongroupId: 'g-2',
      title: '测试标题',
      priority: 'P1',
      executorId: 'me',
      steps: [{ desc: '步骤1', expected: '预期1' }],
    },
    deps,
  )
  assert.equal(res.id, 'tc-created')
  assert.deepEqual(seenPayload, {
    title: '测试标题',
    testplanId: 'tp-1',
    commongroupId: 'g-2',
    priority: 1,
    executorId: 'u-me',
    steps: [{ desc: '步骤1', expected: '预期1' }],
  })

  await assert.rejects(
    () => createTestcaseTool({ projectId: 'OYUZ', title: '坏优先级', priority: 'P9' }, deps),
    /priority 非法/,
  )
})
