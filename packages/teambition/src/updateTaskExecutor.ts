import { request, type RequestOptions } from './request'

/** 修改任务执行人返回值（由 Teambition PUT /v3/task/{taskId}/executor 解析）。 */
export interface UpdateTaskExecutorResult {
  taskId: string
  /** 生效后的执行人 userId；清空执行人（未指派）时为 null */
  executorId: string | null
  updated?: string
}

export interface UpdateTaskExecutorOptions {
  /** 可选，覆盖 x-operator-id（webhook 场景用） */
  operatorId?: string
}

/** 可注入的请求函数（测试用，签名同 request）。 */
export type UpdateTaskExecutorRequestFn = (
  path: string,
  options?: RequestOptions,
) => Promise<unknown>

interface RawTbResponse {
  code?: number
  errorCode?: string
  errorMessage?: string
  result?: unknown
}

function normalizeExecutorId(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null
  const s = String(raw).trim()
  return s ? s : null
}

/**
 * 修改 Teambition 任务执行人（PUT /v3/task/{taskId}/executor）。
 * 传非空 userId 指派给对应成员；传空字符串 "" 或 null 清空执行人（未指派）。
 * @param taskId 任务长 ID
 * @param executorId 目标执行人 userId；传 "" 或 null 表示清空执行人
 * @param options 可选配置（operatorId）
 * @param requestFn 可选请求函数注入（测试用）
 */
export const updateTaskExecutor = async (
  taskId: string,
  executorId: string | null,
  options?: UpdateTaskExecutorOptions,
  requestFn: UpdateTaskExecutorRequestFn = request,
): Promise<UpdateTaskExecutorResult> => {
  const id = String(taskId ?? '').trim()
  if (!id) throw new Error('taskId 不能为空')

  const normalized =
    executorId === null || executorId === undefined ? '' : String(executorId).trim()

  const raw = (await requestFn(`/v3/task/${id}/executor`, {
    method: 'PUT',
    body: { executorId: normalized },
    operatorId: options?.operatorId,
  })) as RawTbResponse | null

  if (
    !raw ||
    raw.errorCode ||
    (raw.code !== undefined && raw.code !== 200) ||
    !raw.result ||
    typeof raw.result !== 'object'
  ) {
    const errCode = raw?.errorCode || (raw?.code !== undefined ? String(raw.code) : 'unknown')
    const errMsg = raw?.errorMessage || '返回缺少 result'
    throw new Error(`Teambition 修改任务执行人失败 (${errCode})：${errMsg}`)
  }

  const r = raw.result as Record<string, unknown>
  const updated = typeof r.updated === 'string' && r.updated ? r.updated : undefined

  return {
    taskId: id,
    executorId: normalizeExecutorId(r.executorId),
    ...(updated ? { updated } : {}),
  }
}

/**
 * 按 taskId 回查任务当前执行人（GET /v3/task/query?taskId=...），用于写后校验。
 * @param taskId 任务长 ID
 * @param options 可选配置（operatorId）
 * @param requestFn 可选请求函数注入（测试用）
 * @returns 当前生效的 executorId（未指派时为 null）
 */
export const getTaskExecutor = async (
  taskId: string,
  options?: UpdateTaskExecutorOptions,
  requestFn: UpdateTaskExecutorRequestFn = request,
): Promise<string | null> => {
  const id = String(taskId ?? '').trim()
  if (!id) throw new Error('taskId 不能为空')

  const raw = (await requestFn(`/v3/task/query?taskId=${encodeURIComponent(id)}`, {
    operatorId: options?.operatorId,
  })) as RawTbResponse | null

  if (!raw || raw.errorCode || (raw.code !== undefined && raw.code !== 200)) {
    const errCode = raw?.errorCode || (raw?.code !== undefined ? String(raw.code) : 'unknown')
    const errMsg = raw?.errorMessage || '查询失败'
    throw new Error(`Teambition 查询任务执行人失败 (${errCode})：${errMsg}`)
  }

  const row = (Array.isArray(raw.result) ? raw.result[0] : raw.result) as Record<
    string,
    unknown
  > | null
  if (!row || typeof row !== 'object') {
    throw new Error(`按 taskId ${id} 未查到任务`)
  }
  return normalizeExecutorId(row.executorId)
}
