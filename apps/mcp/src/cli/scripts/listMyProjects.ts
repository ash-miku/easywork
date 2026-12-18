#!/usr/bin/env node
/**
 * 列出当前登录用户参与的 Teambition 项目（CLI 调试入口 + 核心函数）。
 * 用法: node listMyProjects.js [--q <项目名关键字>]
 */
import { listUserJoinedProjectIds, queryProjects, type TbProject } from '@easywork/teambition'

/** 项目列表项（精简到批量修复入口所需字段）。 */
export interface MyProjectItem {
  projectId: string
  name: string
  /** 任务短编号前缀（如 LTNQ，短编号 = 前缀 + '-' + uniqueId） */
  uniqueIdPrefix?: string
}

/** project/query 单次 projectIds 上限（分批反查）。 */
const IDS_BATCH = 50

/** listMyProjects 工具 options。 */
export interface ListMyProjectsOptions {
  /** 可选。项目名模糊过滤关键字 */
  q?: string
}

/** 过滤归档/模板项目并按关键字模糊匹配项目名（纯函数）。 */
export function filterProjects(projects: TbProject[], q?: string): MyProjectItem[] {
  const kw = String(q ?? '')
    .trim()
    .toLowerCase()
  return projects
    .filter((p) => !p.isArchived && !p.isTemplate)
    .filter((p) => !kw || p.name.toLowerCase().includes(kw))
    .map((p) => ({ projectId: p.id, name: p.name, uniqueIdPrefix: p.uniqueIdPrefix }))
}

/**
 * 列出当前登录用户参与的项目核心函数：user-joined 拿 id 全量 → project/query 批量反查名称与前缀。
 * 原子工具：查询后直接返回数据，不落盘。
 * @param options.q 可选，项目名关键字
 * @returns [{ projectId, name, uniqueIdPrefix }]
 */
export async function listMyProjectsTool(options: ListMyProjectsOptions): Promise<unknown> {
  const { q } = options
  console.error(`listMyProjects q : ${q ?? '(全部)'}`)

  const ids = await listUserJoinedProjectIds()
  if (ids.length === 0) return []

  const batches: string[][] = []
  for (let i = 0; i < ids.length; i += IDS_BATCH) batches.push(ids.slice(i, i + IDS_BATCH))
  const projects = (await Promise.all(batches.map((b) => queryProjects({ projectIds: b })))).flat()

  const list = filterProjects(projects, q)
  console.error(`参与项目 : ${list.length}`)
  return list
}
