import { resolveTargetStatus } from '../service/resolveTargetStatus'
import type { StatusNames } from '../config'
import type { Logger } from '../util/log'

/** handleMerge 依赖的 teambition 接口子集（与 @easywork/teambition 导出签名一致，便于注入 mock）。 */
export interface TeambitionApi {
  getTaskDetail: (shortIds: string | string[], operatorId?: string) => Promise<unknown>
  searchScenarioFieldConfig: (projectId: string, operatorId?: string) => Promise<unknown>
  listTaskTfs: (taskId: string, operatorId?: string) => Promise<Array<{ id: string; name: string }>>
  updateTaskTfs: (
    taskId: string,
    payload: {
      taskflowstatusId: string
      tfsName?: string
      tfsUpdateNote?: string
    },
    operatorId?: string,
  ) => Promise<unknown>
  addTaskComment: (
    taskId: string,
    payload: { content: string; renderMode?: string },
    operatorId?: string,
  ) => Promise<unknown>
}

interface ExtractedTask {
  taskId: string
  sfcId: string | null
  projectId: string | null
  executorId: string | null
  tfsId: string | null
}

export interface MergeResult {
  total: number
  success: number
  skipped: number
  /** 聚合门拦截数：同短编号还有未合并 MR，等待中 */
  pending: number
  failed: Array<{ tbId: string; reason: string }>
}

interface ProcessOneResult {
  tbId: string
  ok: boolean
  skipped?: boolean
  /** 聚合门拦截：等待其余关联 MR 合并 */
  pending?: boolean
  reason?: string
}

interface HandleMergeDeps {
  teambition: TeambitionApi
  statusNames: StatusNames
  /** 按 projectId 覆盖的状态名映射，命中项目时覆盖全局 statusNames 的对应字段 */
  statusNamesByProject?: Record<string, StatusNames>
  tfsUpdateNote: string
  mrLink: string
  log?: Logger
  /** 聚合门（可选）：按短编号查全局未合并 MR；返回非空则暂不流转、评论等待清单。缺省不启用（单 MR 合并即流转） */
  listOpenMrs?: (tbId: string) => Promise<Array<{ mrIid: number; webUrl?: string }>>
}

/**
 * 从 getTaskDetail 原始返回中提取 taskId、sfcId、projectId、executorId、tfsId。
 * 兼容 {result:[...]} 与裸数组两种形态；id/taskId 双兜底。
 */
export const extractTask = (raw: unknown): ExtractedTask | null => {
  let arr: unknown[] | null = null
  if (raw && typeof raw === 'object') {
    const r = raw as { result?: unknown[] }
    if (Array.isArray(r.result)) arr = r.result
    else if (Array.isArray(raw)) arr = raw
  }
  const t = (arr?.[0] ?? null) as Record<string, unknown> | null
  if (!t) return null
  const taskId = (t.taskId as string) || (t.id as string)
  if (!taskId) return null
  return {
    taskId,
    sfcId: (t.sfcId as string) ?? null,
    projectId: (t.projectId as string) ?? null,
    executorId: (t.executorId as string) ?? null,
    tfsId: (t.tfsId as string) ?? null,
  }
}

/**
 * 在场景字段配置列表里按 sfcId 反查 icon。
 * 兼容 {result:[...]} 与裸数组两种形态；_id/id 双兜底。
 */
export const resolveIcon = (sfcId: string, configs: unknown): string | null => {
  let list: unknown[] = []
  if (configs && typeof configs === 'object') {
    const r = configs as { result?: unknown[] }
    list = Array.isArray(r.result) ? r.result : Array.isArray(configs) ? (configs as unknown[]) : []
  }
  const hit = list.find((c) => {
    const item = c as { _id?: string; id?: string }
    return (item._id || item.id) === sfcId
  }) as { icon?: string } | undefined
  return hit ? (hit.icon ?? null) : null
}

/**
 * 在可用流程节点里按名称匹配 taskflowstatusId。
 */
export const resolveNodeId = (
  nodes: Array<{ id: string; name: string }>,
  name: string,
): string | null => {
  const hit = (nodes || []).find((n) => n.name === name)
  return hit ? hit.id : null
}

/**
 * 按任务所属 projectId 选择状态名映射：项目覆盖项 merge 到全局之上，未配置项目回退全局。
 */
export const pickStatusNames = (
  projectId: string | null | undefined,
  statusNames: StatusNames,
  byProject?: Record<string, StatusNames>,
): StatusNames => {
  const override = (projectId && byProject?.[projectId]) || {}
  return { ...statusNames, ...override }
}

/** 解析目标状态名和节点 ID；返回 null 表示无法确定目标状态。 */
const resolveTarget = async (
  task: ExtractedTask,
  tb: TeambitionApi,
  statusNames: StatusNames,
  statusNamesByProject?: Record<string, StatusNames>,
): Promise<{
  targetName: string
  nodeId: string
  nodes: Array<{ id: string; name: string }>
} | null> => {
  const op = task.executorId ?? undefined
  const configs = await tb.searchScenarioFieldConfig(task.projectId as string, op)
  const icon = resolveIcon(task.sfcId as string, configs)
  const effective = pickStatusNames(task.projectId, statusNames, statusNamesByProject)
  const targetName = resolveTargetStatus(icon, effective)
  if (!targetName) return null

  const nodes = await tb.listTaskTfs(task.taskId, op)
  const nodeId = resolveNodeId(nodes, targetName)
  if (!nodeId) return null

  return { targetName, nodeId, nodes }
}

/**
 * 处理单个短编号（自动流转模式）：不带 operator 查任务 → 从 executorId 取操作人 → 反查类型 → 流转 + 评论。
 * - 任务已在目标状态：跳过（不流转、不评论）
 * - 聚合门（deps.listOpenMrs 注入时）：同短编号全局还有未合并 MR → 暂不流转，评论等待清单；
 *   查询失败按无剩余处理（fail-open，不因 GitLab 故障卡住流转）
 */
const processFlow = async (tbId: string, deps: HandleMergeDeps): Promise<ProcessOneResult> => {
  const {
    teambition: tb,
    statusNames,
    statusNamesByProject,
    tfsUpdateNote: note,
    mrLink,
    log,
  } = deps
  try {
    const raw = await tb.getTaskDetail(tbId)
    const task = extractTask(raw)
    if (!task) return { tbId, ok: false, reason: '任务不存在或返回为空' }

    const target = await resolveTarget(task, tb, statusNames, statusNamesByProject)
    if (!target) {
      return { tbId, ok: false, reason: `无法确定目标状态 sfcId=${task.sfcId}` }
    }

    // 任务已在目标状态，跳过
    if (task.tfsId && task.tfsId === target.nodeId) {
      return { tbId, ok: true, skipped: true, reason: '任务已在目标状态，跳过' }
    }

    const op = task.executorId ?? undefined

    // 聚合门：同短编号还有未合并 MR（跨项目，按标题全局搜）时暂不流转，等最后一个合并事件再流转
    if (deps.listOpenMrs) {
      let openMrs: Array<{ mrIid: number; webUrl?: string }> = []
      try {
        openMrs = await deps.listOpenMrs(tbId)
      } catch (e) {
        log?.warn?.('查询关联 open MR 失败，按无剩余处理（fail-open）', {
          tbId,
          error: e instanceof Error ? e.message : String(e),
        })
      }
      if (openMrs.length > 0) {
        const lines = openMrs
          .map((m) => (m.webUrl ? `- [MR!${m.mrIid}](${m.webUrl})` : `- MR!${m.mrIid}`))
          .join('\n')
        await tb.addTaskComment(
          task.taskId,
          {
            content: `${mrLink}已合并；该任务还有 ${openMrs.length} 个关联 MR 待合并，全部合并后自动流转：\n${lines}`,
            renderMode: 'markdown',
          },
          op,
        )
        return { tbId, ok: true, pending: true, reason: `等待其余 ${openMrs.length} 个 MR 合并` }
      }
    }

    // 流转状态
    await tb.updateTaskTfs(
      task.taskId,
      {
        taskflowstatusId: target.nodeId,
        tfsName: target.targetName,
        tfsUpdateNote: note,
      },
      op,
    )

    // 留评论（带真实 MR markdown 链接）
    await tb.addTaskComment(
      task.taskId,
      {
        content: `${mrLink}已合并，任务已自动流转`,
        renderMode: 'markdown',
      },
      op,
    )

    return { tbId, ok: true }
  } catch (e) {
    return { tbId, ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * MR 合并事件主流程：对所有 ticket 统一自动流转状态 + 留评论（带 MR 链接）。
 * - 任务已在目标状态：跳过（不流转、不评论）
 * - 聚合门（deps.listOpenMrs 注入时）：同短编号还有未合并 MR → 计入 pending，不流转
 * @param tbIds 从 commit title 解析出的 Teambition 短编号数组
 * @param deps teambition 接口 + 状态名映射（含可选项目级覆盖） + 流转说明 + MR 链接 + 聚合门 + 日志器
 */
export const handleMerge = async (tbIds: string[], deps: HandleMergeDeps): Promise<MergeResult> => {
  const { log } = deps

  if (tbIds.length === 0) {
    return { total: 0, success: 0, skipped: 0, pending: 0, failed: [] }
  }

  log?.info?.('开始处理合并事件', {
    count: tbIds.length,
    tbIds,
  })

  const results = await Promise.all(tbIds.map((id) => processFlow(id, deps)))

  const failed = results
    .filter((r) => !r.ok)
    .map(({ tbId, reason }) => ({ tbId, reason: reason ?? '' }))
  return {
    total: tbIds.length,
    success: results.filter((r) => r.ok && !r.skipped && !r.pending).length,
    skipped: results.filter((r) => r.skipped).length,
    pending: results.filter((r) => r.pending).length,
    failed,
  }
}
