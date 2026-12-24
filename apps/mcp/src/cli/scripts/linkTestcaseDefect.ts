/**
 * 关联测试计划执行用例与缺陷/任务（原子工具核心函数）。
 * 优先走执行用例侧原生 objectlink/create；缺少 testcase:objectlink:create 时自动降级任务侧 objectlinks 并返回告警。
 */
import {
  getTaskDetail,
  linkTestcaseToTask,
  listUserJoinedProjectIds,
  queryProjects,
  type LinkTestcaseToTaskParams,
  type LinkTestcaseToTaskResult,
  type TbProject,
} from '@easywork/teambition'
import { resolveProjectId } from '../utils/resolveProjectId'

/** linkTestcaseDefect 工具入参。 */
export interface LinkTestcaseDefectToolOptions {
  /** 必填。项目 ID 或项目短编号前缀（如 OYUZ） */
  projectId: string
  /** 必填。测试计划 ID */
  testplanId: string
  /** 必填。执行用例 ID */
  testcaseId: string
  /** 可选。缺陷/任务短编号（如 OYUZ-1728）；与 taskId 至少提供一个 */
  tbId?: string
  /** 可选。缺陷/任务长 ID（优先于 tbId） */
  taskId?: string
}

/** 依赖注入（单元测试用）。 */
export interface LinkTestcaseDefectDeps {
  getTaskDetail: (shortIds: string | string[]) => Promise<unknown>
  linkTestcaseToTask: (params: LinkTestcaseToTaskParams) => Promise<LinkTestcaseToTaskResult>
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: LinkTestcaseDefectDeps = {
  getTaskDetail,
  linkTestcaseToTask,
  listUserJoinedProjectIds,
  queryProjects,
}

function extractTaskId(raw: unknown): string | null {
  let arr: unknown[] | null = null
  if (raw && typeof raw === 'object') {
    const r = raw as { result?: unknown[] }
    if (Array.isArray(r.result)) arr = r.result
    else if (Array.isArray(raw)) arr = raw
  }
  const t = (arr?.[0] ?? null) as Record<string, unknown> | null
  if (!t) return null
  return (t.taskId as string) || (t.id as string) || null
}

/**
 * 关联执行用例与缺陷/任务核心函数。
 * @param options 参数
 * @param deps 可选，依赖注入（单测用）
 */
export async function linkTestcaseDefectTool(
  options: LinkTestcaseDefectToolOptions,
  deps: LinkTestcaseDefectDeps = DEFAULT_DEPS,
): Promise<unknown> {
  const { projectId } = await resolveProjectId(options.projectId, {}, deps)
  const testplanId = String(options.testplanId ?? '').trim()
  const testcaseId = String(options.testcaseId ?? '').trim()
  if (!testplanId) throw new Error('缺少必填参数：testplanId')
  if (!testcaseId) throw new Error('缺少必填参数：testcaseId')

  let taskId = options.taskId?.trim() || ''
  const tbId = options.tbId?.trim() || undefined
  if (!taskId) {
    if (!tbId) throw new Error('必须提供 tbId 或 taskId 之一')
    const resolved = extractTaskId(await deps.getTaskDetail(tbId))
    if (!resolved) throw new Error(`按短编号 ${tbId} 未查到任务`)
    taskId = resolved
  }

  console.error(
    `linkTestcaseDefect projectId=${projectId} testplanId=${testplanId} testcaseId=${testcaseId} taskId=${taskId}`,
  )
  const linkRes = await deps.linkTestcaseToTask({ projectId, testplanId, testcaseId, taskId })

  return {
    ok: true,
    projectId,
    testplanId,
    testcaseId,
    taskId,
    ...(tbId ? { tbId } : {}),
    linkMethod: linkRes.linkMethod,
    ...(linkRes.objectlinkId ? { objectlinkId: linkRes.objectlinkId } : {}),
    ...(linkRes.fallbackReason
      ? {
          fallbackReason: linkRes.fallbackReason,
          warning:
            '当前应用未开通 testcase:objectlink:create，已降级为任务侧 POST /v3/task/{taskId}/objectlinks 关联；建议同时用 tb_add_testcase_comment 在用例下记录缺陷短号/链接以确保测试计划面板可见。',
        }
      : {}),
  }
}
