import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTaskTool, parsePriority, type CreateTaskDeps } from './createTask'
import type { CreateTaskPayload } from '@easywork/teambition'

function makeDeps(overrides: Partial<CreateTaskDeps> = {}): {
  deps: CreateTaskDeps
  captured: CreateTaskPayload[]
} {
  const captured: CreateTaskPayload[] = []
  const deps: CreateTaskDeps = {
    createTask: async (payload) => {
      captured.push(payload)
      return {
        taskId: 'task-100',
        uniqueId: 1728,
        projectId: payload.projectId,
        content: payload.content,
        sfcId: payload.scenariofieldconfigId,
        sprintId: payload.sprintId,
        executorId: payload.executorId,
        priority: payload.priority ?? -10,
        tagIds: payload.tagIds,
      }
    },
    createRtfToken: async (scope, md) => `rtf-tok:${scope}:${md.length}`,
    getUserToken: () => ({ teambition: { userId: 'u-me' } }),
    listUserJoinedProjectIds: async () => ['p-oyuz', 'p-ltnq'],
    queryProjects: async ({ projectIds } = {}) =>
      [
        {
          id: 'p-oyuz',
          name: '新 QueryX',
          uniqueIdPrefix: 'OYUZ',
          isArchived: false,
          isTemplate: false,
        },
        {
          id: 'p-ltnq',
          name: '旧 QueryX',
          uniqueIdPrefix: 'LTNQ',
          isArchived: false,
          isTemplate: false,
        },
      ].filter((p) => !projectIds || projectIds.includes(p.id)),
    searchScenarioFieldConfig: async () => ({
      result: [
        { id: 'sfc-bug', name: '缺陷' },
        { id: 'sfc-task', name: '任务' },
        { id: 'sfc-story', name: '需求' },
      ],
    }),
    searchProjectTags: async () => [
      { id: 'tag-1', name: '自测', isArchived: false },
      { id: 'tag-2', name: '元数据管理', isArchived: false },
      { id: 'tag-old', name: '已归档标签', isArchived: true },
    ],
    searchCustomfields: async () => [
      {
        id: 'cf-sev',
        name: '严重程度',
        type: 'dropDown',
        choices: [
          { id: 'opt-1', value: '致命' },
          { id: 'opt-2', value: '严重' },
          { id: 'opt-3', value: '一般' },
        ],
      },
      { id: 'cf-rtf', name: '缺陷原因及修复方案', type: 'rtf' },
      { id: 'cf-note', name: '备注', type: 'text' },
    ],
    ...overrides,
  }
  return { deps, captured }
}

test('parsePriority：支持中文别名与整数，非法值报错', () => {
  assert.equal(parsePriority('较低'), -10)
  assert.equal(parsePriority('普通'), 0)
  assert.equal(parsePriority('紧急'), 1)
  assert.equal(parsePriority('非常紧急'), 2)
  assert.equal(parsePriority('1'), 1)
  assert.equal(parsePriority(-10), -10)
  assert.throws(() => parsePriority('超高'), /priority 非法/)
})

test('createTaskTool：按前缀、默认缺陷类型、标签名、自定义字段名与 me 解析建单', async () => {
  const { deps, captured } = makeDeps()
  const res = (await createTaskTool(
    {
      projectId: 'oyuz',
      content: '测试缺陷标题',
      note: '**重现步骤**\n1. 点按钮',
      sprintId: 'sp-1',
      executorId: 'me',
      tags: ['自测', '元数据管理'],
      priority: '紧急',
      customfields: {
        严重程度: '严重',
        缺陷原因及修复方案: '根因说明',
        备注: '补充',
      },
    },
    deps,
  )) as Record<string, unknown>

  assert.equal(captured.length, 1)
  assert.deepEqual(captured[0], {
    projectId: 'p-oyuz',
    content: '测试缺陷标题',
    scenariofieldconfigId: 'sfc-bug',
    note: '**重现步骤**\n1. 点按钮',
    rtfValueToken: 'rtf-tok:project:p-oyuz:15',
    sprintId: 'sp-1',
    executorId: 'u-me',
    tagIds: ['tag-1', 'tag-2'],
    priority: 1,
    customfields: [
      { cfId: 'cf-sev', value: [{ id: 'opt-2', title: '严重' }] },
      {
        cfId: 'cf-rtf',
        value: [{ title: '缺陷原因及修复方案', metaString: 'rtf-tok:project:p-oyuz:4' }],
      },
      { cfId: 'cf-note', value: [{ title: '补充' }] },
    ],
  })
  assert.deepEqual(res, {
    taskId: 'task-100',
    tbId: 'OYUZ-1728',
    projectId: 'p-oyuz',
    content: '测试缺陷标题',
    taskType: '缺陷',
    sfcId: 'sfc-bug',
    sprintId: 'sp-1',
    executorId: 'u-me',
    priority: 1,
    tags: ['自测', '元数据管理'],
    link: 'https://www.teambition.com/project/p-oyuz/sprint/section/sp-1/task/task-100',
  })
})

test('createTaskTool：无 sprintId 时使用通用任务链接并支持指定任务类型', async () => {
  const { deps, captured } = makeDeps()
  const res = (await createTaskTool(
    {
      projectId: 'p-oyuz',
      content: '普通任务',
      taskType: '任务',
    },
    deps,
  )) as Record<string, unknown>

  assert.equal(captured[0].scenariofieldconfigId, 'sfc-task')
  assert.equal(res.tbId, 'OYUZ-1728')
  assert.equal(res.link, 'https://www.teambition.com/task/task-100')
})

test('createTaskTool：未知标签或自定义字段选项报错并列出候选', async () => {
  const { deps } = makeDeps()
  await assert.rejects(
    () => createTaskTool({ projectId: 'OYUZ', content: 'x', tags: ['不存在标签'] }, deps),
    /标签未命中：不存在标签.*可用标签：自测、元数据管理/,
  )
  await assert.rejects(
    () =>
      createTaskTool({ projectId: 'OYUZ', content: 'x', customfields: { 严重程度: '爆炸' } }, deps),
    /选项「爆炸」无效；可选值：致命、严重、一般/,
  )
  await assert.rejects(
    () => createTaskTool({ projectId: 'OYUZ', content: 'x', taskType: '史诗' }, deps),
    /未找到任务类型「史诗」.*缺陷\(sfc-bug\)/,
  )
})
