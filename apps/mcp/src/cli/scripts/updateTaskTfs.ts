#!/usr/bin/env node
/**
 * 修改任务流转状态（CLI 调试入口 + 核心函数）。
 * 用法: node updateTaskTfs.js --status <状态名> --tb-id <短编号>
 */
import { getTaskDetail, updateTaskTfsByName, listTaskTfs } from '@easywork/teambition'

/** updateTaskTfs 工具 options。 */
export interface UpdateTaskStatusOptions {
  status?: string
  tbId?: string
  taskId?: string
  note?: string
  list?: boolean
}

/** extractTaskId — 从 getTaskDetail 返回提取 taskId（兼容 {result:[...]} 与裸数组，id/taskId 双兜底）。 */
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
 * 解析 taskId：优先直传 taskId，否则按 tbId 短编号实时查询。
 * @param taskIdArg 任务长 id（可选）
 * @param tbId 任务短编号（可选，与 taskIdArg 至少一个）
 */
async function resolveTaskId(taskIdArg: string | undefined, tbId: string | undefined) {
  if (taskIdArg) return taskIdArg
  if (!tbId) throw new Error('必须提供 tbId 或 taskId 之一')
  const taskId = extractTaskId(await getTaskDetail(tbId))
  if (!taskId) throw new Error(`按短编号 ${tbId} 未查到任务`)
  return taskId
}

/**
 * 修改任务流转状态核心函数。
 * @param options.status 可选，目标状态名（list 模式下不需要）
 * @param options.tbId 可选，任务短编号（如 LTNQ-19995）
 * @param options.taskId 可选，任务长 id（优先于 tbId）
 * @param options.note 可选，流转备注
 * @param options.list 可选，为 true 时仅查询可用流程节点（只读），返回 { list: true, nodes }
 * @returns list 模式返回 { list: true, nodes }；否则返回状态变更结果对象
 */
export async function updateTaskStatus(options: UpdateTaskStatusOptions): Promise<unknown> {
  const { status, tbId, taskId: taskIdArg, note, list } = options

  const taskId = await resolveTaskId(taskIdArg, tbId)

  if (list) {
    const nodes = await listTaskTfs(taskId)
    console.error('可用流程节点（按工作流顺序）:')
    for (const n of nodes) {
      console.error(`  [${(n.kind || '').padEnd(6)}] ${n.name}  →  ${n.id}`)
    }
    return { list: true, nodes }
  }

  if (!status) throw new Error('缺少必填参数：--status')
  return updateTaskTfsByName(taskId, status, note)
}
