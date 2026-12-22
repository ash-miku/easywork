#!/usr/bin/env node
/**
 * 创建 Teambition 任务/缺陷（原子工具核心函数）。
 * 支持按项目短编号前缀（如 OYUZ）、任务类型名（默认「缺陷」）、标签名、优先级中文与自定义字段名自动解析。
 */
import {
  createTask,
  createRtfToken,
  getUserToken,
  listUserJoinedProjectIds,
  queryProjects,
  searchCustomfields,
  searchProjectTags,
  searchScenarioFieldConfig,
  type CreateTaskCustomfield,
  type CreateTaskPayload,
  type CreatedTask,
  type CustomfieldDefinition,
  type TbProject,
  type TbProjectTag,
} from '@easywork/teambition'
import { buildTaskUrl } from '../utils/buildTaskUrl'
import { composeShortId, pickSfcTypes } from './queryTasks'

/** createTask 工具 options。 */
export interface CreateTaskToolOptions {
  /** 必填。项目 ID，或项目短编号前缀（如 OYUZ，自动按参与项目解析） */
  projectId: string
  /** 必填。任务/缺陷标题 */
  content: string
  /** 可选。任务类型名或 sfcId（默认「缺陷」，如 缺陷/任务/需求） */
  taskType?: string
  /** 可选。任务描述/备注（支持 markdown） */
  note?: string
  /** 可选。迭代 ID（可经 tb_search_sprints 获取） */
  sprintId?: string
  /** 可选。执行人 userId；传 "me" 自动指派给当前登录用户 */
  executorId?: string
  /** 可选。参与者 userId 列表 */
  involveMembers?: string[]
  /** 可选。标签名或标签 ID 列表（如 ["自测", "元数据管理"]），自动按项目解析 */
  tags?: string[]
  /** 可选。优先级（较低/普通/紧急/非常紧急，或数值 -10/0/1/2） */
  priority?: string | number
  /** 可选。开始时间（ISO 8601） */
  startDate?: string
  /** 可选。截止时间（ISO 8601） */
  dueDate?: string
  /** 可选。父任务长 ID（创建子任务时传） */
  parentTaskId?: string
  /** 可选。自定义字段映射：{ 字段名或cfId: 值或值数组 }，下拉/多选按选项名自动解析 */
  customfields?: Record<string, string | string[]>
}

/** 外部依赖集合（用于单元测试注入）。 */
export interface CreateTaskDeps {
  createTask: (payload: CreateTaskPayload) => Promise<CreatedTask>
  createRtfToken: (scope: string, markdown: string) => Promise<string>
  getUserToken: () => { teambition: { userId: string } } | null
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
  searchCustomfields: (projectId: string) => Promise<CustomfieldDefinition[]>
  searchProjectTags: (projectId: string) => Promise<TbProjectTag[]>
  searchScenarioFieldConfig: (projectId: string) => Promise<unknown>
}

const DEFAULT_DEPS: CreateTaskDeps = {
  createTask,
  createRtfToken,
  getUserToken,
  listUserJoinedProjectIds,
  queryProjects,
  searchCustomfields,
  searchProjectTags,
  searchScenarioFieldConfig,
}

const PREFIX_RE = /^[A-Za-z]+$/

const PRIORITY_NAME_MAP: Record<string, number> = {
  较低: -10,
  低: -10,
  普通: 0,
  中: 0,
  紧急: 1,
  高: 1,
  非常紧急: 2,
  很高: 2,
}

/**
 * 解析优先级入参：接受中文名称或整数（-10/0/1/2）。
 * @throws 非法优先级值
 */
export function parsePriority(raw: string | number): number {
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw)) {
      throw new Error(
        `priority 非法：「${raw}」——应为整数（-10 较低 / 0 普通 / 1 紧急 / 2 非常紧急）`,
      )
    }
    return raw
  }
  const s = String(raw ?? '').trim()
  if (s in PRIORITY_NAME_MAP) return PRIORITY_NAME_MAP[s]
  if (/^-?\d+$/.test(s)) return Number(s)
  throw new Error(`priority 非法：「${raw}」——支持 较低(-10) / 普通(0) / 紧急(1) / 非常紧急(2)`)
}

/**
 * 解析项目 ID 与短编号前缀：纯字母按参与项目的 uniqueIdPrefix 匹配，否则视为 projectId。
 */
async function resolveProject(
  projectIdOrPrefix: string,
  deps: CreateTaskDeps,
): Promise<{ projectId: string; uniqueIdPrefix?: string }> {
  const input = String(projectIdOrPrefix ?? '').trim()
  if (!input) throw new Error('缺少必填参数：projectId')

  if (PREFIX_RE.test(input)) {
    const upper = input.toUpperCase()
    const joinedIds = await deps.listUserJoinedProjectIds()
    const projects = joinedIds.length
      ? (await deps.queryProjects({ projectIds: joinedIds })).filter(
          (p) => !p.isArchived && !p.isTemplate,
        )
      : []
    const hits = projects.filter((p) => p.uniqueIdPrefix?.trim().toUpperCase() === upper)
    if (hits.length === 1) {
      return { projectId: hits[0].id, uniqueIdPrefix: hits[0].uniqueIdPrefix?.trim().toUpperCase() }
    }
    const candidates = projects
      .map((p) => `${p.name}(prefix=${p.uniqueIdPrefix || '无'}, id=${p.id})`)
      .join('；')
    if (hits.length > 1) {
      throw new Error(`前缀「${upper}」命中多个项目，请直接传 projectId：${candidates}`)
    }
    throw new Error(`未找到短编号前缀为「${upper}」的项目；当前参与项目：${candidates || '无'}`)
  }

  let uniqueIdPrefix: string | undefined
  try {
    const [proj] = await deps.queryProjects({ projectIds: [input] })
    const p = proj?.uniqueIdPrefix?.trim()
    if (p && PREFIX_RE.test(p)) uniqueIdPrefix = p.toUpperCase()
  } catch (err) {
    console.error(
      `反查项目短编号前缀失败（不影响建单，返回将不含 tbId）：${err instanceof Error ? err.message : err}`,
    )
  }
  return { projectId: input, uniqueIdPrefix }
}

/**
 * 按任务类型名或 sfcId 解析项目下的 scenariofieldconfigId（默认「缺陷」）。
 */
async function resolveTaskType(
  projectId: string,
  taskTypeRaw: string | undefined,
  deps: CreateTaskDeps,
): Promise<{ sfcId: string; taskType: string }> {
  const wanted = String(taskTypeRaw ?? '缺陷').trim() || '缺陷'
  const sfcTypes = pickSfcTypes(await deps.searchScenarioFieldConfig(projectId))
  const hit = sfcTypes.find((t) => t.id === wanted || t.name === wanted)
  if (!hit) {
    const available = sfcTypes.map((t) => `${t.name}(${t.id})`).join('、') || '无'
    throw new Error(`项目中未找到任务类型「${wanted}」；可用类型：${available}`)
  }
  return { sfcId: hit.id, taskType: hit.name }
}

/**
 * 按标签名或 ID 解析 tagIds，未命中时报错并列出项目全部未归档标签名。
 */
async function resolveTags(
  projectId: string,
  tags: string[],
  deps: CreateTaskDeps,
): Promise<{ tagIds: string[]; tagNames: string[] }> {
  const cleaned = [...new Set(tags.map((t) => String(t ?? '').trim()).filter(Boolean))]
  if (!cleaned.length) return { tagIds: [], tagNames: [] }

  const projectTags = await deps.searchProjectTags(projectId)
  const activeTags = projectTags.filter((t) => !t.isArchived)
  const pool = activeTags.length > 0 ? activeTags : projectTags

  const tagIds: string[] = []
  const tagNames: string[] = []
  const missing: string[] = []

  for (const item of cleaned) {
    const hit = pool.find((t) => t.id === item || t.name === item)
    if (!hit) {
      missing.push(item)
    } else {
      tagIds.push(hit.id)
      tagNames.push(hit.name)
    }
  }

  if (missing.length > 0) {
    const available = pool.map((t) => t.name).join('、') || '无'
    throw new Error(`标签未命中：${missing.join('、')}；本项目可用标签：${available}`)
  }
  return { tagIds, tagNames }
}

/**
 * 解析自定义字段名与值（下拉/多选按选项名解析 id+title，rtf 生成 rtfValueToken，文本/数字直接传 title）。
 */
async function resolveCustomfields(
  projectId: string,
  input: Record<string, string | string[]>,
  deps: CreateTaskDeps,
): Promise<CreateTaskCustomfield[]> {
  const entries = Object.entries(input)
  if (!entries.length) return []

  const defs = await deps.searchCustomfields(projectId)
  const out: CreateTaskCustomfield[] = []

  for (const [keyRaw, rawVal] of entries) {
    const key = keyRaw.trim()
    const field = defs.find((d) => d.id === key || d.name === key)
    if (!field) {
      const available = defs
        .filter((d) => d.type !== 'lookup' && d.type !== 'lookup2')
        .map((d) => d.name)
        .join('、')
      throw new Error(`项目中未找到自定义字段「${key}」；可用字段：${available || '无'}`)
    }

    const values = (Array.isArray(rawVal) ? rawVal : [rawVal])
      .map((v) => String(v ?? '').trim())
      .filter(Boolean)
    if (!values.length) {
      throw new Error(`自定义字段「${field.name}」的值不能为空`)
    }

    if (field.choices && field.choices.length > 0) {
      const resolvedValues = values.map((v) => {
        const hit = field.choices!.find((c) => c.id === v || c.value === v)
        if (!hit) {
          const opts = field.choices!.map((c) => c.value).join('、')
          throw new Error(`自定义字段「${field.name}」选项「${v}」无效；可选值：${opts}`)
        }
        return { id: hit.id, title: hit.value }
      })
      out.push({ cfId: field.id, value: resolvedValues })
    } else if (field.type === 'rtf') {
      const markdown = values.join('\n')
      const token = await deps.createRtfToken(`project:${projectId}`, markdown)
      if (!token) throw new Error(`自定义字段「${field.name}」生成富文本 token 失败`)
      out.push({ cfId: field.id, value: [{ title: field.name, metaString: token }] })
    } else {
      out.push({ cfId: field.id, value: values.map((v) => ({ title: v })) })
    }
  }

  return out
}

/**
 * 创建 Teambition 任务/缺陷核心函数。
 * @param options 任务创建参数
 * @param deps 可选，依赖注入（单测用）
 * @returns { taskId, tbId?, projectId, content, taskType, sfcId, sprintId?, executorId?, priority?, tags?, link }
 */
export async function createTaskTool(
  options: CreateTaskToolOptions,
  deps: CreateTaskDeps = DEFAULT_DEPS,
): Promise<unknown> {
  const content = String(options.content ?? '').trim()
  if (!content) throw new Error('缺少必填参数：content（任务标题）')

  const { projectId, uniqueIdPrefix } = await resolveProject(options.projectId, deps)
  const { sfcId, taskType } = await resolveTaskType(projectId, options.taskType, deps)

  let executorId = options.executorId?.trim() || undefined
  if (executorId && executorId.toLowerCase() === 'me') {
    const token = deps.getUserToken()
    if (!token?.teambition?.userId) {
      throw new Error('未登录：executorId="me" 需要当前登录用户身份，请先调用 tb_login')
    }
    executorId = token.teambition.userId
  }

  const priority = options.priority !== undefined ? parsePriority(options.priority) : undefined

  const { tagIds, tagNames } = options.tags?.length
    ? await resolveTags(projectId, options.tags, deps)
    : { tagIds: [], tagNames: [] }

  const customfields =
    options.customfields && Object.keys(options.customfields).length > 0
      ? await resolveCustomfields(projectId, options.customfields, deps)
      : undefined

  // 非空 note 自动经 createRtfToken 转富文本 token，保证 Teambition 前台正常渲染 markdown（失败静默降级纯文本）
  let rtfValueToken: string | undefined
  if (options.note && options.note.trim()) {
    try {
      const tok = await deps.createRtfToken(`project:${projectId}`, options.note)
      if (tok) rtfValueToken = tok
    } catch (err) {
      console.error(
        `生成备注富文本 token 失败（将降级纯文本 note 提交）：${err instanceof Error ? err.message : err}`,
      )
    }
  }

  const payload: CreateTaskPayload = {
    projectId,
    content,
    scenariofieldconfigId: sfcId,
    ...(options.note !== undefined ? { note: options.note } : {}),
    ...(rtfValueToken ? { rtfValueToken } : {}),
    ...(options.sprintId?.trim() ? { sprintId: options.sprintId.trim() } : {}),
    ...(executorId ? { executorId } : {}),
    ...(options.involveMembers?.length ? { involveMembers: options.involveMembers } : {}),
    ...(tagIds.length > 0 ? { tagIds } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(options.startDate?.trim() ? { startDate: options.startDate.trim() } : {}),
    ...(options.dueDate?.trim() ? { dueDate: options.dueDate.trim() } : {}),
    ...(options.parentTaskId?.trim() ? { parentTaskId: options.parentTaskId.trim() } : {}),
    ...(customfields?.length ? { customfields } : {}),
  }

  console.error(
    `createTask projectId=${projectId} type=${taskType}(${sfcId}) sprint=${payload.sprintId ?? '-'} tags=${tagNames.join(',') || '-'}`,
  )

  const created = await deps.createTask(payload)
  const resolvedSprintId = created.sprintId ?? payload.sprintId
  const tbId =
    uniqueIdPrefix && created.uniqueId !== undefined
      ? composeShortId(uniqueIdPrefix, String(created.uniqueId))
      : undefined
  const link = resolvedSprintId
    ? buildTaskUrl(projectId, resolvedSprintId, created.taskId)
    : `https://www.teambition.com/task/${created.taskId}`

  return {
    taskId: created.taskId,
    ...(tbId ? { tbId } : {}),
    projectId,
    content: created.content,
    taskType,
    sfcId: created.sfcId ?? sfcId,
    ...(resolvedSprintId ? { sprintId: resolvedSprintId } : {}),
    ...((created.executorId ?? executorId) ? { executorId: created.executorId ?? executorId } : {}),
    ...(created.priority !== undefined
      ? { priority: created.priority }
      : priority !== undefined
        ? { priority }
        : {}),
    ...(tagNames.length > 0 ? { tags: tagNames } : {}),
    link,
  }
}
