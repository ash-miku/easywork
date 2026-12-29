/**
 * 在 Teambition 测试计划下创建用例分组（原子工具核心函数）。
 * 支持传 projectId 或项目短编号前缀（如 OYUZ），支持传 parentId 创建多级子分组，默认幂等复用同父级下的同名分组。
 */
import {
  createTestplanGroup,
  getTestplanGroups,
  listUserJoinedProjectIds,
  queryProjects,
  type CreateTestplanGroupPayload,
  type TbProject,
  type TbTestcaseGroup,
  type TestplanGroupsResult,
} from '@easywork/teambition'
import { resolveProjectId } from '../utils/resolveProjectId'

/** createTestplanGroup 工具入参。 */
export interface CreateTestplanGroupToolOptions {
  /** 必填。项目 ID 或项目短编号前缀（如 OYUZ、LTNQ） */
  projectId: string
  /** 必填。测试计划 ID */
  testplanId: string
  /** 必填。分组名称 */
  name: string
  /** 可选。父分组 ID（省略时创建一级分组） */
  parentId?: string
  /** 可选。若同父分组下已存在同名分组是否直接复用（默认 true） */
  reuseExisting?: boolean
}

/** 依赖注入（单元测试用）。 */
export interface CreateTestplanGroupDeps {
  getTestplanGroups: (projectId: string, testplanId: string) => Promise<TestplanGroupsResult>
  createTestplanGroup: (
    projectId: string,
    testplanId: string,
    payload: CreateTestplanGroupPayload,
  ) => Promise<TbTestcaseGroup>
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: CreateTestplanGroupDeps = {
  getTestplanGroups,
  createTestplanGroup,
  listUserJoinedProjectIds,
  queryProjects,
}

/**
 * 在测试计划下创建（或复用）用例分组核心函数。
 * @param options 创建参数
 * @param deps 可选，依赖注入（单测用）
 */
export async function createTestplanGroupTool(
  options: CreateTestplanGroupToolOptions,
  deps: CreateTestplanGroupDeps = DEFAULT_DEPS,
): Promise<{
  projectId: string
  testplanId: string
  reused: boolean
  group: TbTestcaseGroup
}> {
  const { projectId } = await resolveProjectId(options.projectId, {}, deps)
  const testplanId = String(options.testplanId ?? '').trim()
  const name = String(options.name ?? '').trim()
  const parentId = options.parentId ? String(options.parentId).trim() : undefined
  const reuseExisting = options.reuseExisting ?? true
  if (!testplanId) throw new Error('testplanId 不能为空')
  if (!name) throw new Error('name 不能为空')

  if (reuseExisting) {
    const { groups } = await deps.getTestplanGroups(projectId, testplanId)
    const existing = groups.find((g) => {
      if (g.isRoot) return false
      if (g.name !== name) return false
      const directParent = g.ancestorIds[g.ancestorIds.length - 1]
      return parentId ? directParent === parentId : g.ancestorIds.length === 0
    })
    if (existing) {
      console.error(`reuseTestplanGroup id=${existing.id} name=${existing.name}`)
      return { projectId, testplanId, reused: true, group: existing }
    }
  }

  console.error(
    `createTestplanGroup projectId=${projectId} testplanId=${testplanId} name=${name} parentId=${parentId || '(根)'}`,
  )
  const group = await deps.createTestplanGroup(projectId, testplanId, {
    name,
    ...(parentId ? { parentId } : {}),
  })
  return { projectId, testplanId, reused: false, group }
}
