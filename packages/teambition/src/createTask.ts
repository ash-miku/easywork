import { request, type RequestOptions } from './request'

/** 创建任务时的自定义字段值项。 */
export interface CreateTaskCustomfieldValue {
  /** 选项 ID（下拉/多选/成员等类型用） */
  id?: string
  /** 字段展示文本/值 */
  title: string
  /** 富文本 token（rtf 字段用 createRtfToken 生成） */
  metaString?: string
}

/** 创建任务时的自定义字段项。 */
export interface CreateTaskCustomfield {
  /** 自定义字段 ID */
  cfId: string
  /** 字段值集合 */
  value: CreateTaskCustomfieldValue[]
}

/** POST /v3/task/create 请求载荷。 */
export interface CreateTaskPayload {
  /** 必填。项目 ID */
  projectId: string
  /** 必填。任务标题 */
  content: string
  /** 可选。任务描述/备注 */
  note?: string
  /** 可选。备注富文本 token（由 createRtfToken(`project:${projectId}`, markdown) 生成） */
  rtfValueToken?: string
  /** 可选。任务类型 ID（scenariofieldconfigId） */
  scenariofieldconfigId?: string
  /** 可选。迭代 ID */
  sprintId?: string
  /** 可选。执行人用户 ID */
  executorId?: string
  /** 可选。参与者用户 ID 列表 */
  involveMembers?: string[]
  /** 可选。标签 ID 列表 */
  tagIds?: string[]
  /** 可选。优先级（-10 较低 / 0 普通 / 1 紧急 / 2 非常紧急） */
  priority?: number
  /** 可选。开始时间（ISO 8601） */
  startDate?: string
  /** 可选。截止时间（ISO 8601） */
  dueDate?: string
  /** 可选。父任务 ID（创建子任务时传） */
  parentTaskId?: string
  /** 可选。任务列表 ID */
  tasklistId?: string
  /** 可选。看板分组 ID */
  stageId?: string
  /** 可选。自定义字段列表 */
  customfields?: CreateTaskCustomfield[]
}

/** 创建成功后的精简任务信息。 */
export interface CreatedTask {
  taskId: string
  uniqueId?: number
  projectId: string
  content: string
  sfcId?: string
  sprintId?: string
  executorId?: string
  tfsId?: string
  priority?: number
  tagIds?: string[]
}

/** 可注入的请求函数签名（便于单测替换）。 */
export type CreateTaskRequestFn = (path: string, options?: RequestOptions) => Promise<unknown>

/**
 * 创建 Teambition 任务（POST /v3/task/create）。
 * Teambition 部分业务校验错误会返回 HTTP 200 + errorCode/result=null，本函数会显式校验并抛错。
 * @param payload 任务创建载荷
 * @param options 可选 operatorId 覆盖
 * @param requestFn 可选，请求函数注入（测试用）
 * @returns 创建后的精简任务对象
 */
export const createTask = async (
  payload: CreateTaskPayload,
  options?: { operatorId?: string },
  requestFn: CreateTaskRequestFn = request,
): Promise<CreatedTask> => {
  const projectId = String(payload?.projectId ?? '').trim()
  const content = String(payload?.content ?? '').trim()
  if (!projectId) throw new Error('projectId 不能为空')
  if (!content) throw new Error('content 不能为空')

  const body: Record<string, unknown> = { projectId, content }
  if (payload.note !== undefined) body.note = payload.note
  if (payload.rtfValueToken) {
    body.noteRenderMode = 'rtf'
    body.noteRtfValueToken = payload.rtfValueToken
  }
  if (payload.scenariofieldconfigId) body.scenariofieldconfigId = payload.scenariofieldconfigId
  if (payload.sprintId) body.sprintId = payload.sprintId
  if (payload.executorId) body.executorId = payload.executorId
  if (payload.involveMembers?.length) body.involveMembers = payload.involveMembers
  if (payload.tagIds?.length) body.tagIds = payload.tagIds
  if (payload.priority !== undefined) body.priority = payload.priority
  if (payload.startDate) body.startDate = payload.startDate
  if (payload.dueDate) body.dueDate = payload.dueDate
  if (payload.parentTaskId) body.parentTaskId = payload.parentTaskId
  if (payload.tasklistId) body.tasklistId = payload.tasklistId
  if (payload.stageId) body.stageId = payload.stageId
  if (payload.customfields?.length) body.customfields = payload.customfields

  const raw = (await requestFn('/v3/task/create', {
    method: 'POST',
    body,
    operatorId: options?.operatorId,
  })) as {
    code?: number
    errorCode?: string
    errorMessage?: string
    result?: Record<string, unknown> | null
  } | null

  // Teambition 参数/权限业务错误有时返回 HTTP 200 + errorCode + result: null
  if (
    !raw ||
    raw.errorCode ||
    (raw.code !== undefined && raw.code !== 200) ||
    !raw.result ||
    typeof raw.result !== 'object'
  ) {
    const errCode = raw?.errorCode || (raw?.code !== undefined ? String(raw.code) : 'unknown')
    const errMsg = raw?.errorMessage || '返回缺少 result'
    throw new Error(`Teambition 创建任务失败 (${errCode})：${errMsg}`)
  }

  const r = raw.result
  const taskId = String(r.taskId ?? r.id ?? '').trim()
  if (!taskId) {
    throw new Error('Teambition 创建任务返回缺少 taskId')
  }

  const uniqueIdRaw = r.uniqueId
  const uniqueId =
    typeof uniqueIdRaw === 'number'
      ? uniqueIdRaw
      : typeof uniqueIdRaw === 'string' && /^\d+$/.test(uniqueIdRaw)
        ? Number(uniqueIdRaw)
        : undefined

  return {
    taskId,
    ...(uniqueId !== undefined ? { uniqueId } : {}),
    projectId: r.projectId ? String(r.projectId) : projectId,
    content: r.content ? String(r.content) : content,
    ...(r.sfcId ? { sfcId: String(r.sfcId) } : {}),
    ...(r.sprintId ? { sprintId: String(r.sprintId) } : {}),
    ...(r.executorId ? { executorId: String(r.executorId) } : {}),
    ...(r.tfsId ? { tfsId: String(r.tfsId) } : {}),
    ...(typeof r.priority === 'number' ? { priority: r.priority } : {}),
    ...(Array.isArray(r.tagIds) ? { tagIds: r.tagIds.map((x) => String(x)) } : {}),
  }
}
