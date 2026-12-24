/**
 * 更新测试计划执行用例的工作流状态（或只读查询可用状态列表，对称于 tb_update_task_status）。
 */
import {
  listTestcaseFlowStatuses,
  listUserJoinedProjectIds,
  queryProjects,
  updateTestcaseFlowStatus,
  type TbProject,
  type TbTestcaseFlowStatus,
} from '@easywork/teambition'
import { resolveProjectId } from '../utils/resolveProjectId'

/** updateTestcaseStatus 工具入参。 */
export interface UpdateTestcaseStatusToolOptions {
  /** 必填。项目 ID 或项目短编号前缀（如 OYUZ） */
  projectId: string
  /** 必填。测试计划 ID */
  testplanId: string
  /** 必填（list=true 时可留空）。执行用例 ID */
  testcaseId?: string
  /** 目标状态名或 flowStatusId（如 已通过 / 未通过 / 阻塞 / 执行中；list=true 时不传） */
  status?: string
  /** 为 true 时仅查询项目可用的测试工作流状态列表（只读） */
  list?: boolean
}

/** 依赖注入（单元测试用）。 */
export interface UpdateTestcaseStatusDeps {
  listTestcaseFlowStatuses: (projectId: string) => Promise<TbTestcaseFlowStatus[]>
  updateTestcaseFlowStatus: (
    projectId: string,
    testplanId: string,
    testcaseId: string,
    flowStatusId: string,
  ) => Promise<unknown>
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: UpdateTestcaseStatusDeps = {
  listTestcaseFlowStatuses,
  updateTestcaseFlowStatus,
  listUserJoinedProjectIds,
  queryProjects,
}

/**
 * 更新执行用例状态或列出项目可用测试状态核心函数。
 * @param options 参数
 * @param deps 可选，依赖注入（单测用）
 */
export async function updateTestcaseStatusTool(
  options: UpdateTestcaseStatusToolOptions,
  deps: UpdateTestcaseStatusDeps = DEFAULT_DEPS,
): Promise<unknown> {
  const { projectId } = await resolveProjectId(options.projectId, {}, deps)
  const statuses = await deps.listTestcaseFlowStatuses(projectId)

  if (options.list) {
    console.error(`可用测试工作流状态 (${statuses.length}):`)
    for (const s of statuses) {
      console.error(`  ${s.name} -> ${s.id}`)
    }
    return { list: true, projectId, statuses }
  }

  const testplanId = String(options.testplanId ?? '').trim()
  const testcaseId = String(options.testcaseId ?? '').trim()
  const wanted = String(options.status ?? '').trim()
  if (!testplanId) throw new Error('缺少必填参数：testplanId')
  if (!testcaseId) throw new Error('缺少必填参数：testcaseId')
  if (!wanted) throw new Error('缺少必填参数：status（或传 list=true 查询可用状态）')

  const target = statuses.find((s) => s.name === wanted || s.id === wanted)
  if (!target) {
    const available = statuses.map((s) => `${s.name}(${s.id})`).join('、') || '无'
    throw new Error(`测试工作流状态「${wanted}」无效；可用状态：${available}`)
  }

  console.error(
    `updateTestcaseStatus projectId=${projectId} testplanId=${testplanId} testcaseId=${testcaseId} -> ${target.name}(${target.id})`,
  )
  const result = await deps.updateTestcaseFlowStatus(projectId, testplanId, testcaseId, target.id)
  return {
    ok: true,
    projectId,
    testplanId,
    testcaseId,
    flowStatusId: target.id,
    statusName: target.name,
    result,
  }
}
