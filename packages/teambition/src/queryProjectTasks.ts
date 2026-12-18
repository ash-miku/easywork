import { request } from './request'
import { readPaged, assertPageCode } from './pagedResponse'

/** 查询选项。 */
export interface QueryProjectTasksOptions {
  /** TQL 查询语句（如 'sprintId = xxx AND isDone = false'），缺省返回项目全部任务 */
  q?: string
  /** 每页长度（自动翻页用，默认 100） */
  pageSize?: number
}

/** 项目任务精简项（短编号 tbId 由调用方按项目前缀组装）。 */
export interface TbProjectTask {
  taskId: string
  /** 任务数字 ID（短编号 = 项目前缀 + '-' + uniqueId，如 LTNQ-19995） */
  uniqueId: string
  content: string
  priority: number
  isDone: boolean
  sprintId?: string
  sfcId?: string
  tfsId?: string
  executorId?: string
  dueDate?: string
  created?: string
}

/** 查询结果。 */
export interface QueryProjectTasksResult {
  tasks: TbProjectTask[]
  /** 服务端报告的符合条件的任务总数 */
  totalSize?: number
  /** 达到翻页上限被截断时为 true */
  truncated: boolean
}

/** 可注入的请求函数（测试用，签名同 request）。 */
export type RequestFn = (
  path: string,
  options?: { method?: string; body?: unknown; headers?: Record<string, string> },
) => Promise<unknown>

const MAX_PAGES = 20

/** 提取任务精简项（taskId 兼容 id/taskId 双兜底，脏数据丢弃）。 */
function pickTask(raw: Record<string, unknown>): TbProjectTask | null {
  const taskId =
    raw.taskId !== undefined ? String(raw.taskId) : raw.id !== undefined ? String(raw.id) : ''
  const uniqueId = raw.uniqueId !== undefined ? String(raw.uniqueId) : ''
  const content = raw.content !== undefined ? String(raw.content) : ''
  if (!taskId || !content) return null
  return {
    taskId,
    uniqueId,
    content,
    priority: typeof raw.priority === 'number' ? raw.priority : 0,
    isDone: raw.isDone === true || raw.isDone === 1,
    sprintId: raw.sprintId !== undefined ? String(raw.sprintId) : undefined,
    sfcId: raw.sfcId !== undefined ? String(raw.sfcId) : undefined,
    tfsId: raw.tfsId !== undefined ? String(raw.tfsId) : undefined,
    executorId: raw.executorId !== undefined ? String(raw.executorId) : undefined,
    dueDate: raw.dueDate !== undefined ? String(raw.dueDate) : undefined,
    created: raw.created !== undefined ? String(raw.created) : undefined,
  }
}

/**
 * 按 TQL 查询项目任务列表（GET /v3/project/{projectId}/task/query），自动翻页拉全量。
 * @param projectId 项目 ID
 * @param opts 查询参数（q 为 TQL 语句；pageSize 为翻页粒度）
 * @param requestFn 可选，请求函数注入（测试用）
 * @returns 精简任务列表 + totalSize + 是否触顶截断
 */
export const queryProjectTasks = async (
  projectId: string,
  opts?: QueryProjectTasksOptions,
  requestFn: RequestFn = request,
): Promise<QueryProjectTasksResult> => {
  if (!projectId) throw new Error('projectId 不能为空')

  const pageSize = opts?.pageSize && opts.pageSize > 0 ? opts.pageSize : 100
  const tasks: TbProjectTask[] = []
  let totalSize: number | undefined
  let pageToken = ''
  let truncated = false

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({ pageSize: String(pageSize) })
    if (opts?.q) params.set('q', opts.q)
    if (pageToken) params.set('pageToken', pageToken)

    const {
      code,
      result,
      nextPageToken,
      totalSize: rawTotal,
    } = readPaged(await requestFn(`/v3/project/${projectId}/task/query?${params.toString()}`))
    assertPageCode(code, '任务查询')
    if (typeof rawTotal === 'number') totalSize = rawTotal
    for (const row of result) {
      const t = pickTask(row)
      if (t) tasks.push(t)
    }
    pageToken = typeof nextPageToken === 'string' ? nextPageToken : ''
    if (!pageToken) break
    if (i === MAX_PAGES - 1) truncated = true
  }

  return { tasks, totalSize, truncated }
}
