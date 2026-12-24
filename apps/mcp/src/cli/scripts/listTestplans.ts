/**
 * 列出项目下的 Teambition 测试计划（原子工具核心函数）。
 * 支持传 projectId 或项目短编号前缀（如 OYUZ），可选按名称模糊过滤与包含已暂停计划。
 */
import {
  listTestplans,
  listUserJoinedProjectIds,
  queryProjects,
  type ListTestplansOptions,
  type TbProject,
  type TbTestplanSummary,
} from '@easywork/teambition'
import { resolveProjectId } from '../utils/resolveProjectId'

/** listTestplans 工具入参。 */
export interface ListTestplansToolOptions {
  /** 必填。项目 ID 或项目短编号前缀（如 OYUZ） */
  projectId: string
  /** 可选。测试计划名称模糊过滤关键字 */
  q?: string
  /** 可选。是否包含已暂停/挂起的测试计划（默认 false） */
  includeSuspended?: boolean
}

/** 依赖注入（单元测试用）。 */
export interface ListTestplansDeps {
  listTestplans: (projectId: string, opts?: ListTestplansOptions) => Promise<TbTestplanSummary[]>
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: ListTestplansDeps = {
  listTestplans,
  listUserJoinedProjectIds,
  queryProjects,
}

/**
 * 列出项目测试计划核心函数。
 * @param options 查询参数
 * @param deps 可选，依赖注入（单测用）
 */
export async function listTestplansTool(
  options: ListTestplansToolOptions,
  deps: ListTestplansDeps = DEFAULT_DEPS,
): Promise<{
  projectId: string
  count: number
  testplans: TbTestplanSummary[]
}> {
  const { projectId } = await resolveProjectId(options.projectId, {}, deps)
  const includeSuspended = options.includeSuspended ?? false
  const kw = String(options.q ?? '')
    .trim()
    .toLowerCase()

  console.error(
    `listTestplans projectId=${projectId} q=${kw || '(全部)'} includeSuspended=${includeSuspended}`,
  )
  const all = await deps.listTestplans(projectId, { includeSuspended })
  const testplans = kw ? all.filter((p) => p.name.toLowerCase().includes(kw)) : all
  console.error(`命中测试计划 : ${testplans.length}/${all.length}`)

  return {
    projectId,
    count: testplans.length,
    testplans,
  }
}
