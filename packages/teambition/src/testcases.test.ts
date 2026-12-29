import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TbBusinessError,
  listTestplans,
  getTestplanGroups,
  queryTestplanTestcases,
  listTestcaseFlowStatuses,
  listTestcaseObjectLinks,
  updateTestcaseFlowStatus,
  addTestcaseComment,
  linkTestcaseToTask,
  createTestplanGroup,
  createTestcase,
} from './testcases'

test('listTestplans：支持翻页与 includeSuspended 参数，遇业务 code!=200 抛错', async () => {
  const paths: string[] = []
  const plans = await listTestplans('p-1', { includeSuspended: true }, async (path) => {
    paths.push(path)
    if (!path.includes('pageToken=')) {
      return {
        code: 200,
        nextPageToken: 'tok-2',
        result: [{ id: 'tp-1', name: '计划 A', isSuspended: false }],
      }
    }
    return {
      code: 200,
      result: [{ id: 'tp-2', name: '计划 B', isSuspended: true, dueDate: '2026-12-31' }],
    }
  })

  assert.equal(paths.length, 2)
  assert.match(paths[0]!, /\/v3\/project\/p-1\/testplan\?.*includeSuspended=true/)
  assert.match(paths[1]!, /pageToken=tok-2/)
  assert.deepEqual(plans, [
    { id: 'tp-1', name: '计划 A', isSuspended: false },
    { id: 'tp-2', name: '计划 B', isSuspended: true, dueDate: '2026-12-31' },
  ])

  await assert.rejects(
    () =>
      listTestplans('p-1', undefined, async () => ({
        code: 403,
        errorCode: '00005',
        errorMessage: 'NoPermission',
      })),
    (err) => err instanceof TbBusinessError && err.tbCode === 403 && err.tbErrorCode === '00005',
  )
})

test('getTestplanGroups：翻页拉取并构建 groupId → 完整路径', async () => {
  const res = await getTestplanGroups('p-1', 'tp-1', undefined, async (path) => {
    if (!path.includes('pageToken=')) {
      return {
        code: 200,
        nextPageToken: 'g-2',
        result: [{ id: 'g-root', name: '用户权限', ancestorIds: [], isRoot: true }],
      }
    }
    return {
      code: 200,
      result: [{ id: 'g-leaf', name: '角色管理', ancestorIds: ['g-root'], isRoot: false }],
    }
  })

  assert.equal(res.groups.length, 2)
  assert.deepEqual(res.pathById.get('g-root'), ['用户权限'])
  assert.deepEqual(res.pathById.get('g-leaf'), ['用户权限', '角色管理'])
})

test('queryTestplanTestcases：保留全部执行用例字段、解析分组路径并标记 truncated', async () => {
  const res = await queryTestplanTestcases('p-1', 'tp-1', undefined, async (path) => {
    if (path.includes('/commongroup')) {
      return {
        code: 200,
        result: [
          { id: 'g-1', name: '权限中心', ancestorIds: [] },
          { id: 'g-2', name: '角色管理', ancestorIds: ['g-1'] },
        ],
      }
    }
    return {
      code: 200,
      totalSize: 1,
      result: [
        {
          id: 'tc-1',
          title: '检查角色管理',
          precondition: '已登录管理员',
          steps: [
            { desc: '打开页面', expected: '显示列表', actual: '500', resultStatus: 'failed' },
          ],
          customfields: [{ cfId: 'cf-1', value: [{ title: 'UI' }] }],
          priority: 1,
          caseType: 'functional',
          flowstatusId: 'fs-1',
          executorId: 'u-1',
          isDone: false,
          accomplished: '2026-12-20T00:00:00Z',
          commongroup: { _id: 'g-2', name: '角色管理', ancestorIds: ['g-1'] },
          tagIds: ['tag-1'],
          fromHubTestcaseId: 'hub-1',
          sfcId: 'sfc-tc',
          testplanId: 'tp-1',
        },
      ],
    }
  })

  assert.equal(res.truncated, false)
  assert.equal(res.totalSize, 1)
  assert.equal(res.testcases.length, 1)
  assert.deepEqual(res.testcases[0], {
    id: 'tc-1',
    title: '检查角色管理',
    precondition: '已登录管理员',
    steps: [{ desc: '打开页面', expected: '显示列表', actual: '500', resultStatus: 'failed' }],
    customfields: [{ cfId: 'cf-1', value: [{ title: 'UI' }] }],
    priority: 1,
    caseType: 'functional',
    flowstatusId: 'fs-1',
    executorId: 'u-1',
    isDone: false,
    accomplished: '2026-12-20T00:00:00Z',
    commongroup: { id: 'g-2', name: '角色管理', ancestorIds: ['g-1'] },
    module: '角色管理',
    group: '权限中心',
    groupPath: ['权限中心', '角色管理'],
    groupIds: ['g-1', 'g-2'],
    tagIds: ['tag-1'],
    fromHubTestcaseId: 'hub-1',
    sfcId: 'sfc-tc',
    testplanId: 'tp-1',
  })

  // 超过 MAX_PAGES(20) 仍有 nextPageToken 时 truncated=true
  let pageCount = 0
  const trunc = await queryTestplanTestcases('p-1', 'tp-1', undefined, async (path) => {
    if (path.includes('/commongroup')) return { code: 200, result: [] }
    pageCount++
    return {
      code: 200,
      nextPageToken: `p-${pageCount}`,
      result: [{ id: `tc-${pageCount}`, title: `t-${pageCount}` }],
    }
  })
  assert.equal(pageCount, 20)
  assert.equal(trunc.truncated, true)
  assert.equal(trunc.testcases.length, 20)
})

test('queryTestplanTestcases：分组与用例并行请求双双失败时不触发 unhandledRejection', async () => {
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)

  try {
    await assert.rejects(
      () =>
        queryTestplanTestcases('p-1', 'tp-1', undefined, async (path) => {
          if (path.includes('/commongroup')) {
            await new Promise((r) => setTimeout(r, 15))
            throw new Error('commongroup 401')
          }
          throw new Error('testcase/query 401')
        }),
      /401/,
    )
    await new Promise((r) => setTimeout(r, 30))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('listTestcaseFlowStatuses：过滤已删除节点并支持翻页', async () => {
  const statuses = await listTestcaseFlowStatuses('p-1', undefined, async () => ({
    code: 200,
    result: [
      { id: 'fs-1', name: '执行中', kind: 'unset', pos: 1 },
      { id: 'fs-del', name: '废弃旧节点', isDeleted: true },
      { id: 'fs-2', name: '已通过', kind: 'end', pos: 2 },
    ],
  }))
  assert.deepEqual(statuses, [
    { id: 'fs-1', name: '执行中', kind: 'unset', pos: 1 },
    { id: 'fs-2', name: '已通过', kind: 'end', pos: 2 },
  ])
})

test('listTestcaseObjectLinks：必传 projectId 与 parentType=testcase 并解析关联项', async () => {
  let seenPath = ''
  const links = await listTestcaseObjectLinks('tc-1', 'p-1', undefined, async (path) => {
    seenPath = path
    return {
      code: 200,
      result: [
        {
          id: 'ol-1',
          parentId: 'tc-1',
          parentType: 'testcase',
          linkedId: 'task-99',
          linkedType: 'task',
          title: '页面报错',
        },
      ],
    }
  })
  assert.match(seenPath, /^\/v3\/testcase\/tc-1\/objectlink\/list\?/)
  assert.match(seenPath, /projectId=p-1/)
  assert.match(seenPath, /parentType=testcase/)
  assert.deepEqual(links, [
    {
      id: 'ol-1',
      parentId: 'tc-1',
      parentType: 'testcase',
      linkedId: 'task-99',
      linkedType: 'task',
      title: '页面报错',
    },
  ])
})

test('updateTestcaseFlowStatus & addTestcaseComment：正确路径/方法与长度校验', async () => {
  const calls: Array<{ path: string; method?: string; body?: unknown }> = []
  await updateTestcaseFlowStatus(
    'p-1',
    'tp-1',
    'tc-1',
    'fs-pass',
    undefined,
    async (path, opts) => {
      calls.push({ path, method: opts?.method, body: opts?.body })
      return { code: 200, result: { updated: true } }
    },
  )
  await addTestcaseComment('p-1', 'tp-1', 'tc-1', '已验证通过', undefined, async (path, opts) => {
    calls.push({ path, method: opts?.method, body: opts?.body })
    return { code: 200, result: { id: 'cmt-1' } }
  })

  assert.deepEqual(calls, [
    {
      path: '/v3/project/p-1/testplan/tp-1/testcase/tc-1/flowStatusId',
      method: 'PUT',
      body: { flowStatusId: 'fs-pass' },
    },
    {
      path: '/v3/project/p-1/testplan/tp-1/testcase/tc-1/comment/create',
      method: 'POST',
      body: { content: '已验证通过' },
    },
  ])

  await assert.rejects(
    () => addTestcaseComment('p-1', 'tp-1', 'tc-1', 'x'.repeat(10001)),
    /超过最大长度 10000/,
  )
})

test('linkTestcaseToTask：原生成功直接返回；遇 403/00005 自动降级任务侧关联；非权限错误直接抛出', async () => {
  // 1. 原生成功
  const native = await linkTestcaseToTask(
    { projectId: 'p-1', testplanId: 'tp-1', testcaseId: 'tc-1', taskId: 'task-1' },
    async (path, opts) => {
      assert.equal(path, '/v3/project/p-1/testplan/tp-1/testcase/tc-1/objectlink/create')
      assert.deepEqual(opts?.body, { linkedId: 'task-1', linkedType: 'task' })
      return { code: 200, result: { objectlinkId: 'ol-native' } }
    },
  )
  assert.deepEqual(native, { linkMethod: 'testcase_objectlink', objectlinkId: 'ol-native' })

  // 2. 业务 code=403 / errorCode=00005 → 自动降级
  const calledPaths: string[] = []
  const fallback = await linkTestcaseToTask(
    { projectId: 'p-1', testplanId: 'tp-1', testcaseId: 'tc-1', taskId: 'task-1' },
    async (path, opts) => {
      calledPaths.push(path)
      if (path.includes('/testcase/tc-1/objectlink/create')) {
        return {
          code: 403,
          errorCode: '00005',
          errorMessage: 'NoPermission',
          accessDeniedDetail: { requiredScopes: ['testcase:objectlink:create'] },
        }
      }
      assert.equal(path, '/v3/task/task-1/objectlinks')
      assert.deepEqual(opts?.body, { linkedId: 'tc-1', linkedType: 'testcase' })
      return { code: 200, result: { id: 'ol-fb' } }
    },
  )
  assert.equal(calledPaths.length, 2)
  assert.equal(fallback.linkMethod, 'task_objectlink_fallback')
  assert.equal(fallback.objectlinkId, 'ol-fb')
  assert.match(fallback.fallbackReason ?? '', /testcase:objectlink:create/)

  // 3. 非 403 参数错误不静默降级，直接抛错
  let callCount = 0
  await assert.rejects(
    () =>
      linkTestcaseToTask(
        { projectId: 'p-1', testplanId: 'tp-1', testcaseId: 'tc-1', taskId: 'task-1' },
        async () => {
          callCount++
          return { code: 400, errorCode: '10002', errorMessage: 'Invalid linkedId' }
        },
      ),
    /Invalid linkedId/,
  )
  assert.equal(callCount, 1)
})

test('createTestplanGroup：支持一级与子分组创建及空参数校验', async () => {
  const res = await createTestplanGroup(
    'p-1',
    'tp-1',
    { name: '空库冷建', parentId: 'g-root' },
    'op-1',
    async (path, opts) => {
      assert.equal(path, '/v3/project/p-1/testplan/tp-1/commongroup/create')
      assert.equal(opts?.method, 'POST')
      assert.equal(opts?.operatorId, 'op-1')
      assert.deepEqual(opts?.body, { name: '空库冷建', parentId: 'g-root' })
      return {
        code: 200,
        result: { id: 'g-child', name: '空库冷建', ancestorIds: ['g-root'], isRoot: false },
      }
    },
  )
  assert.deepEqual(res, {
    id: 'g-child',
    name: '空库冷建',
    ancestorIds: ['g-root'],
    isRoot: false,
  })

  await assert.rejects(() => createTestplanGroup('p-1', 'tp-1', { name: '  ' }), /name 不能为空/)
})

test('createTestcase：透传 testplanId/commongroupId/steps/priority/executorId 并返回摘要', async () => {
  const res = await createTestcase(
    'p-1',
    {
      title: 'MySQL 冷建基准',
      testplanId: 'tp-1',
      commongroupId: 'g-1',
      precondition: '已准备源库',
      steps: [{ desc: '触发采集', expected: '空壳数为 0' }],
      priority: 0,
      executorId: 'u-me',
    },
    undefined,
    async (path, opts) => {
      assert.equal(path, '/v3/project/p-1/testcase/create')
      assert.equal(opts?.method, 'POST')
      assert.deepEqual(opts?.body, {
        title: 'MySQL 冷建基准',
        testplanId: 'tp-1',
        commongroupId: 'g-1',
        precondition: '已准备源库',
        steps: [{ desc: '触发采集', expected: '空壳数为 0' }],
        priority: 0,
        executorId: 'u-me',
      })
      return {
        code: 200,
        result: {
          id: 'tc-new',
          title: 'MySQL 冷建基准',
          projectId: 'p-1',
          testplanId: 'tp-1',
          fromHubTestcaseId: 'hub-new',
          flowstatusId: 'fs-review',
          executorId: 'u-me',
          precondition: '已准备源库',
        },
      }
    },
  )
  assert.deepEqual(res, {
    id: 'tc-new',
    title: 'MySQL 冷建基准',
    projectId: 'p-1',
    testplanId: 'tp-1',
    commongroupId: 'g-1',
    fromHubTestcaseId: 'hub-new',
    flowstatusId: 'fs-review',
    executorId: 'u-me',
    precondition: '已准备源库',
    priority: 0,
  })
})
