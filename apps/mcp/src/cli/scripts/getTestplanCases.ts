/**
 * 查询测试计划下的执行测试用例（原子工具核心函数）。
 * 支持按模块/分组、工作流状态名、执行人（含 "me"）、用例 ID 列表过滤，以及按需并发拉取关联对象。
 */
import {
  getUserToken,
  listTestcaseFlowStatuses,
  listTestcaseObjectLinks,
  listUserJoinedProjectIds,
  queryProjects,
  queryTestplanTestcases,
  type QueryTestplanTestcasesResult,
  type TbObjectLink,
  type TbProject,
  type TbTestcase,
  type TbTestcaseFlowStatus,
} from '@easywork/teambition'
import { resolveProjectId } from '../utils/resolveProjectId'
import { parseStatusNames } from './queryTasks'

const LINK_CONCURRENCY = 5

/** getTestplanCases 工具入参。 */
export interface GetTestplanCasesToolOptions {
  /** 必填。项目 ID 或项目短编号前缀（如 OYUZ） */
  projectId: string
  /** 必填。测试计划 ID */
  testplanId: string
  /** 可选。按模块或分组路径模糊过滤（逗号分隔多关键字，命中任一即保留） */
  module?: string
  /** 可选。逗号分隔测试工作流状态名或状态 ID（如 待评审,执行中,未通过） */
  statuses?: string
  /** 可选。按执行人 userId 过滤；传 "me" 匹配当前登录用户 */
  executorId?: string
  /** 可选。精确过滤指定执行用例 ID 列表（数组或逗号分隔字符串） */
  caseIds?: string[] | string
  /** 可选。是否并发拉取每条命中用例的关联对象（如已关联缺陷），默认 false 以避免大计划 N+1 */
  includeLinks?: boolean
}

/** 增强后的执行用例返回项（附 flowStatusName 与可选 objectLinks）。 */
export interface EnrichedTestcaseItem extends TbTestcase {
  flowStatusName?: string
  objectLinks?: TbObjectLink[]
  objectLinksError?: string
}

/** 依赖注入（单元测试用）。 */
export interface GetTestplanCasesDeps {
  queryTestplanTestcases: (
    projectId: string,
    testplanId: string,
  ) => Promise<QueryTestplanTestcasesResult>
  listTestcaseFlowStatuses: (projectId: string) => Promise<TbTestcaseFlowStatus[]>
  listTestcaseObjectLinks: (testcaseId: string, projectId: string) => Promise<TbObjectLink[]>
  getUserToken: () => { teambition: { userId: string } } | null
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: GetTestplanCasesDeps = {
  queryTestplanTestcases,
  listTestcaseFlowStatuses,
  listTestcaseObjectLinks,
  getUserToken,
  listUserJoinedProjectIds,
  queryProjects,
}

/** 有界并发 map，保持输出顺序一致。 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      results[idx] = await worker(items[idx]!, idx)
    }
  })
  await Promise.all(workers)
  return results
}

function normalizeCaseIds(raw: string[] | string | undefined): Set<string> | null {
  if (!raw) return null
  const arr = Array.isArray(raw) ? raw : String(raw).split(/[，,]/)
  const cleaned = arr.map((s) => String(s ?? '').trim()).filter(Boolean)
  return cleaned.length > 0 ? new Set(cleaned) : null
}

/**
 * 查询测试计划执行用例核心函数。
 * @param options 查询与筛选参数
 * @param deps 可选，依赖注入（单测用）
 */
export async function getTestplanCasesTool(
  options: GetTestplanCasesToolOptions,
  deps: GetTestplanCasesDeps = DEFAULT_DEPS,
): Promise<unknown> {
  const { projectId } = await resolveProjectId(options.projectId, {}, deps)
  const testplanId = String(options.testplanId ?? '').trim()
  if (!testplanId) throw new Error('缺少必填参数：testplanId')

  let executorId = options.executorId?.trim() || undefined
  if (executorId && executorId.toLowerCase() === 'me') {
    const token = deps.getUserToken()
    if (!token?.teambition?.userId) {
      throw new Error('未登录：executorId="me" 需要当前登录用户身份，请先调用 tb_login')
    }
    executorId = token.teambition.userId
  }

  console.error(
    `getTestplanCases projectId=${projectId} testplanId=${testplanId} includeLinks=${Boolean(options.includeLinks)}`,
  )

  const [{ testcases: allCases, totalSize, truncated }, flowStatuses] = await Promise.all([
    deps.queryTestplanTestcases(projectId, testplanId),
    deps.listTestcaseFlowStatuses(projectId),
  ])

  const statusNameById = new Map(flowStatuses.map((s) => [s.id, s.name]))
  let filtered: EnrichedTestcaseItem[] = allCases.map((tc) => ({
    ...tc,
    ...(tc.flowstatusId && statusNameById.has(tc.flowstatusId)
      ? { flowStatusName: statusNameById.get(tc.flowstatusId) }
      : {}),
  }))

  // 1. caseIds 精确过滤
  const caseIdSet = normalizeCaseIds(options.caseIds)
  if (caseIdSet) {
    filtered = filtered.filter((c) => caseIdSet.has(c.id))
  }

  // 2. executorId 过滤
  if (executorId) {
    filtered = filtered.filter((c) => c.executorId === executorId)
  }

  // 3. module / 分组路径模糊过滤
  if (options.module && options.module.trim()) {
    const keywords = parseStatusNames(options.module).map((k) => k.toLowerCase())
    filtered = filtered.filter((c) => {
      const target = `${c.module}/${c.groupPath.join('/')}`.toLowerCase()
      return keywords.some((kw) => target.includes(kw))
    })
  }

  // 4. statuses 工作流状态过滤
  let statusFilter:
    { statuses: string[]; matched: string[]; unmatched: string[]; filteredOut: number } | undefined
  if (options.statuses && options.statuses.trim()) {
    const wanted = parseStatusNames(options.statuses)
    if (!wanted.length) {
      throw new Error('statuses 参数为空：应为逗号分隔状态名或状态 ID（如 待评审,执行中,未通过）')
    }
    const matchedIds = new Set<string>()
    const matched: string[] = []
    const unmatched: string[] = []
    for (const w of wanted) {
      const hit = flowStatuses.find((s) => s.name === w || s.id === w)
      if (hit) {
        matchedIds.add(hit.id)
        if (!matched.includes(hit.name)) matched.push(hit.name)
      } else {
        unmatched.push(w)
      }
    }
    if (matchedIds.size === 0) {
      const available = flowStatuses.map((s) => `${s.name}(${s.id})`).join('、') || '无'
      throw new Error(
        `statuses 全部未命中测试工作流状态：${unmatched.join('、')}；可用状态：${available}`,
      )
    }
    const before = filtered.length
    filtered = filtered.filter((c) => c.flowstatusId && matchedIds.has(c.flowstatusId))
    statusFilter = {
      statuses: wanted,
      matched,
      unmatched,
      filteredOut: before - filtered.length,
    }
  }

  // 5. 按需并发拉取用例关联对象
  if (options.includeLinks && filtered.length > 0) {
    filtered = await mapWithConcurrency(filtered, LINK_CONCURRENCY, async (tc) => {
      try {
        const objectLinks = await deps.listTestcaseObjectLinks(tc.id, projectId)
        return { ...tc, objectLinks }
      } catch (err) {
        return {
          ...tc,
          objectLinks: [],
          objectLinksError: err instanceof Error ? err.message : String(err),
        }
      }
    })
  }

  console.error(`命中执行用例 : ${filtered.length}/${allCases.length}`)
  return {
    projectId,
    testplanId,
    totalFetched: allCases.length,
    ...(totalSize !== undefined ? { totalSize } : {}),
    count: filtered.length,
    truncated,
    flowStatuses,
    testcases: filtered,
    ...(statusFilter ? { statusFilter } : {}),
  }
}
