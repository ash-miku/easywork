import { request, type RequestOptions } from './request'

/** 修改任务标题返回值（由 Teambition PUT /v3/task/{taskId}/content 解析）。 */
export interface UpdateTaskContentResult {
  taskId: string
  content: string
  updated?: string
  /** 服务端返回 code=204（与原值一致未改写）时为 true */
  unchanged?: boolean
}

/** 修改任务备注返回值（由 Teambition PUT /v3/task/{taskId}/note 解析）。 */
export interface UpdateTaskNoteResult {
  taskId: string
  note: string
  updated?: string
  /** 服务端返回 code=204（与原值一致未改写）时为 true */
  unchanged?: boolean
}

/** 查询任务标题与备注的回查结果。 */
export interface TaskContentAndNote {
  taskId: string
  content: string
  note: string
}

export interface UpdateTaskOptions {
  /** 可选，覆盖 x-operator-id（webhook 场景用） */
  operatorId?: string
}

export interface UpdateTaskNoteOptions extends UpdateTaskOptions {
  /** 可选，富文本 token（由 createRtfToken(`task:${taskId}`, markdown) 生成）；传入时附带 renderMode: 'rtf' */
  rtfValueToken?: string
}

/** 可注入的请求函数（测试用，签名同 request）。 */
export type UpdateTaskRequestFn = (path: string, options?: RequestOptions) => Promise<unknown>

interface RawTbResponse {
  code?: number
  errorCode?: string
  errorMessage?: string
  result?: unknown
}

function assertTbWriteResponse(
  raw: RawTbResponse | null,
  actionLabel: string,
): { unchanged: true } | { unchanged: false; result: Record<string, unknown> } {
  if (!raw || raw.errorCode || (raw.code !== undefined && raw.code !== 200 && raw.code !== 204)) {
    const errCode = raw?.errorCode || (raw?.code !== undefined ? String(raw.code) : 'unknown')
    const errMsg = raw?.errorMessage || '请求失败'
    throw new Error(`Teambition ${actionLabel}失败 (${errCode})：${errMsg}`)
  }

  // Teambition 更新值与原值完全相同时返回 HTTP 200 + code=204 + result=null
  if (raw.code === 204) {
    return { unchanged: true }
  }

  if (!raw.result || typeof raw.result !== 'object') {
    const errCode = raw.code !== undefined ? String(raw.code) : 'unknown'
    const errMsg = raw.errorMessage || '返回缺少 result'
    throw new Error(`Teambition ${actionLabel}失败 (${errCode})：${errMsg}`)
  }

  return { unchanged: false, result: raw.result as Record<string, unknown> }
}

/**
 * 修改 Teambition 任务标题（PUT /v3/task/{taskId}/content）。
 * @param taskId 任务长 ID
 * @param content 新任务标题（不可为空白）
 * @param options 可选配置（operatorId）
 * @param requestFn 可选请求函数注入（测试用）
 */
export const updateTaskContent = async (
  taskId: string,
  content: string,
  options?: UpdateTaskOptions,
  requestFn: UpdateTaskRequestFn = request,
): Promise<UpdateTaskContentResult> => {
  const id = String(taskId ?? '').trim()
  if (!id) throw new Error('taskId 不能为空')

  const trimmed = String(content ?? '').trim()
  if (!trimmed) throw new Error('content 不能为空')

  const raw = (await requestFn(`/v3/task/${id}/content`, {
    method: 'PUT',
    body: { content: trimmed },
    operatorId: options?.operatorId,
  })) as RawTbResponse | null

  const parsed = assertTbWriteResponse(raw, '修改任务标题')
  if (parsed.unchanged) {
    return { taskId: id, content: trimmed, unchanged: true }
  }

  const r = parsed.result
  const updated = typeof r.updated === 'string' && r.updated ? r.updated : undefined
  const returnedContent =
    typeof r.content === 'string' && r.content.length > 0 ? r.content : trimmed

  return {
    taskId: id,
    content: returnedContent,
    ...(updated ? { updated } : {}),
  }
}

/**
 * 修改 Teambition 任务备注/描述（PUT /v3/task/{taskId}/note）。
 * 支持传空字符串 "" 清空备注；传入 options.rtfValueToken 时附带 renderMode: "rtf" 保留富文本渲染。
 * @param taskId 任务长 ID
 * @param note 新备注内容（传 "" 可清空）
 * @param options 可选配置（operatorId、rtfValueToken）
 * @param requestFn 可选请求函数注入（测试用）
 */
export const updateTaskNote = async (
  taskId: string,
  note: string,
  options?: UpdateTaskNoteOptions,
  requestFn: UpdateTaskRequestFn = request,
): Promise<UpdateTaskNoteResult> => {
  const id = String(taskId ?? '').trim()
  if (!id) throw new Error('taskId 不能为空')
  if (note === null || note === undefined) {
    throw new Error('note 不能为 null 或 undefined')
  }

  const normalizedNote = String(note)
  const body: Record<string, unknown> = { note: normalizedNote }
  if (options?.rtfValueToken) {
    body.renderMode = 'rtf'
    body.rtfValueToken = options.rtfValueToken
  }

  const raw = (await requestFn(`/v3/task/${id}/note`, {
    method: 'PUT',
    body,
    operatorId: options?.operatorId,
  })) as RawTbResponse | null

  const parsed = assertTbWriteResponse(raw, '修改任务备注')
  if (parsed.unchanged) {
    return { taskId: id, note: normalizedNote, unchanged: true }
  }

  const r = parsed.result
  const updated = typeof r.updated === 'string' && r.updated ? r.updated : undefined
  const returnedNote = r.note === undefined ? normalizedNote : r.note === null ? '' : String(r.note)

  return {
    taskId: id,
    note: returnedNote,
    ...(updated ? { updated } : {}),
  }
}

/**
 * 按 taskId 回查任务当前标题与备注（GET /v3/task/query?taskId=...），用于写后校验。
 * @param taskId 任务长 ID
 * @param options 可选配置（operatorId）
 * @param requestFn 可选请求函数注入（测试用）
 */
export const getTaskContentAndNote = async (
  taskId: string,
  options?: UpdateTaskOptions,
  requestFn: UpdateTaskRequestFn = request,
): Promise<TaskContentAndNote> => {
  const id = String(taskId ?? '').trim()
  if (!id) throw new Error('taskId 不能为空')

  const raw = (await requestFn(`/v3/task/query?taskId=${encodeURIComponent(id)}`, {
    operatorId: options?.operatorId,
  })) as RawTbResponse | null

  if (!raw || raw.errorCode || (raw.code !== undefined && raw.code !== 200)) {
    const errCode = raw?.errorCode || (raw?.code !== undefined ? String(raw.code) : 'unknown')
    const errMsg = raw?.errorMessage || '查询失败'
    throw new Error(`Teambition 查询任务失败 (${errCode})：${errMsg}`)
  }

  const row = (Array.isArray(raw.result) ? raw.result[0] : raw.result) as Record<
    string,
    unknown
  > | null
  if (!row || typeof row !== 'object') {
    throw new Error(`按 taskId ${id} 未查到任务`)
  }

  return {
    taskId: id,
    content: row.content == null ? '' : String(row.content),
    note: row.note == null ? '' : String(row.note),
  }
}
