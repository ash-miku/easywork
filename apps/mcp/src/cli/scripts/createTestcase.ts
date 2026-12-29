/**
 * 在 Teambition 项目（或指定测试计划）下创建测试用例（原子工具核心函数）。
 * 支持 projectId 短编号前缀自动解析、priority（0~3 或 P0~P3）、executorId="me" 自动解析。
 */
import {
  createTestcase,
  getUserToken,
  listUserJoinedProjectIds,
  queryProjects,
  type CreatedTestcase,
  type CreateTestcasePayload,
  type CreateTestcaseStep,
  type TbProject,
} from '@easywork/teambition'
import { resolveProjectId } from '../utils/resolveProjectId'

/** createTestcase 工具入参。 */
export interface CreateTestcaseToolOptions {
  /** 必填。项目 ID 或项目短编号前缀（如 OYUZ、LTNQ） */
  projectId: string
  /** 必填。用例标题 */
  title: string
  /** 可选。目标测试计划 ID（传入时直接在该测试计划下创建执行用例） */
  testplanId?: string
  /** 可选。所属分组 ID（tb_create_testplan_group 返回） */
  commongroupId?: string
  /** 可选。前置条件 */
  precondition?: string
  /** 可选。测试步骤列表（每项含 desc 与 expected） */
  steps?: CreateTestcaseStep[]
  /** 可选。优先级：数字 0/1/2/3 或字符串 P0/P1/P2/P3 */
  priority?: number | string
  /** 可选。执行人 userId（传 "me" 自动解析为当前登录用户） */
  executorId?: string
  /** 可选。用例类型 */
  caseType?: string | number
  /** 可选。标签 ID 列表 */
  tagIds?: string[]
}

/** 依赖注入（单元测试用）。 */
export interface CreateTestcaseDeps {
  createTestcase: (projectId: string, payload: CreateTestcasePayload) => Promise<CreatedTestcase>
  getUserToken: () => { teambition?: { userId?: string } } | null
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: CreateTestcaseDeps = {
  createTestcase,
  getUserToken,
  listUserJoinedProjectIds,
  queryProjects,
}

const PRIORITY_ALIAS: Record<string, number> = {
  p0: 0,
  p1: 1,
  p2: 2,
  p3: 3,
}

/** 将 P0~P3 或数字字符串规范化为 Teambition 用例优先级数字。 */
export function parseTestcasePriority(raw: number | string | undefined): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || raw < 0) {
      throw new Error(`priority 非法：${raw}（应为 0/1/2/3 或 P0/P1/P2/P3）`)
    }
    return raw
  }
  const s = String(raw).trim().toLowerCase()
  if (s in PRIORITY_ALIAS) return PRIORITY_ALIAS[s]
  if (/^\d+$/.test(s)) return Number(s)
  throw new Error(`priority 非法：${raw}（应为 0/1/2/3 或 P0/P1/P2/P3）`)
}

/**
 * 创建 Teambition 测试用例核心函数。
 * @param options 创建参数
 * @param deps 可选，依赖注入（单测用）
 */
export async function createTestcaseTool(
  options: CreateTestcaseToolOptions,
  deps: CreateTestcaseDeps = DEFAULT_DEPS,
): Promise<CreatedTestcase> {
  const { projectId } = await resolveProjectId(options.projectId, {}, deps)
  const title = String(options.title ?? '').trim()
  if (!title) throw new Error('title 不能为空')

  let executorId = options.executorId ? String(options.executorId).trim() : undefined
  if (executorId?.toLowerCase() === 'me') {
    const uid = deps.getUserToken()?.teambition?.userId?.trim()
    if (!uid) throw new Error('executorId="me" 解析失败：未登录 Teambition，请先调用 tb_login')
    executorId = uid
  }

  const priority = parseTestcasePriority(options.priority)
  const payload: CreateTestcasePayload = {
    title,
    ...(options.testplanId?.trim() ? { testplanId: options.testplanId.trim() } : {}),
    ...(options.commongroupId?.trim() ? { commongroupId: options.commongroupId.trim() } : {}),
    ...(options.precondition !== undefined ? { precondition: options.precondition } : {}),
    ...(options.steps ? { steps: options.steps } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(executorId ? { executorId } : {}),
    ...(options.caseType !== undefined ? { caseType: options.caseType } : {}),
    ...(options.tagIds ? { tagIds: options.tagIds } : {}),
  }

  console.error(
    `createTestcase projectId=${projectId} testplanId=${payload.testplanId || '(用例库)'} title=${title}`,
  )
  return deps.createTestcase(projectId, payload)
}
