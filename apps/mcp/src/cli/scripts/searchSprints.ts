#!/usr/bin/env node
/**
 * 搜索项目迭代（CLI 调试入口 + 核心函数）。
 * 用法: node searchSprints.js --project-id <projectId> [--q <迭代名关键字>]
 */
import { searchSprint } from '@easywork/teambition'
import { extractItems } from '../utils/extractItems'

/** 迭代精简项。 */
export interface SprintItem {
  id: string
  name: string
  status?: string
  startDate?: string
  dueDate?: string
}

/** searchSprints 工具 options。 */
export interface SearchSprintsOptions {
  /** 必填。项目 ID（tb_get_task 返回的 projectId） */
  projectId: string
  /** 可选。迭代名字模糊查关键字 */
  q?: string
}

/** 从 searchSprint 原始返回提取精简迭代列表（缺 id/name 丢弃，可选字段仅有值时携带）。 */
export function pickSprintItems(raw: unknown): SprintItem[] {
  const out: SprintItem[] = []
  for (const s of extractItems(raw)) {
    const id = s.id !== undefined ? String(s.id) : ''
    const name = s.name !== undefined ? String(s.name) : ''
    if (!id || !name) continue
    const item: SprintItem = { id, name }
    if (s.status !== undefined) item.status = String(s.status)
    if (s.startDate !== undefined) item.startDate = String(s.startDate)
    if (s.dueDate !== undefined) item.dueDate = String(s.dueDate)
    out.push(item)
  }
  return out
}

/**
 * 搜索项目迭代核心函数。
 * 原子工具：查询后直接返回数据，不落盘。
 * @param options.projectId 必填，项目 ID
 * @param options.q 可选，迭代名关键字
 * @returns 迭代精简列表（含 id，供 tb_query_tasks 的 TQL sprintId 过滤）
 */
export async function searchSprintsTool(options: SearchSprintsOptions): Promise<unknown> {
  const { projectId: projectIdRaw, q } = options
  const projectId = String(projectIdRaw ?? '').trim()
  if (!projectId) throw new Error('缺少必填参数：projectId')

  console.error(`searchSprints projectId : ${projectId} q : ${q ?? '(全部)'}`)
  const raw = await searchSprint(projectId, q ? { q } : undefined)
  const sprints = pickSprintItems(raw)
  console.error(`命中迭代 : ${sprints.length}`)
  return sprints
}
