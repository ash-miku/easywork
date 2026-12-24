/**
 * Teambition OpenAPI v3 测试计划 / 执行用例 / 测试工作流状态 / 对象关联数据结构。
 */

/** 单条测试步骤（保留执行实际结果与状态字段）。 */
export interface TbTestStep {
  /** 操作描述 */
  desc: string
  /** 预期结果 */
  expected: string
  /** 实际结果（执行用例可能携带） */
  actual?: string
  /** 步骤执行结果状态 */
  resultStatus?: string | number
}

/** 测试计划分组节点。 */
export interface TbTestcaseGroup {
  id: string
  name: string
  ancestorIds: string[]
  isRoot?: boolean
}

/** 测试用例原始分组引用。 */
export interface TbTestcaseCommongroupRef {
  id?: string
  name?: string
  ancestorIds?: string[]
}

/** Teambition 测试计划摘要。 */
export interface TbTestplanSummary {
  id: string
  name: string
  dueDate?: string
  startDate?: string
  isSuspended?: boolean
  created?: string
  updated?: string
}

/** Teambition 测试用例工作流状态节点。 */
export interface TbTestcaseFlowStatus {
  id: string
  name: string
  kind?: string
  pos?: number
}

/** Teambition 对象关联项（如执行用例关联的缺陷任务）。 */
export interface TbObjectLink {
  id: string
  parentId?: string
  parentType?: string
  linkedId: string
  linkedType: string
  title?: string
  created?: string
}

/** Teambition 执行测试用例（保留 OpenAPI 完整业务字段 + 解析后的分组路径）。 */
export interface TbTestcase {
  /** 执行用例 ID */
  id: string
  /** 用例标题 */
  title: string
  /** 前置条件 */
  precondition: string
  /** 测试步骤列表 */
  steps: TbTestStep[]
  /** 自定义字段列表 */
  customfields?: unknown[]
  /** 优先级数值（通常 0=P0 / 1=P1 / 2=P2 / 3=P3） */
  priority: number
  /** 用例类型 */
  caseType?: string | number
  /** 测试工作流状态 ID */
  flowstatusId?: string
  /** 执行人 userId */
  executorId?: string
  /** 是否已完成 */
  isDone: boolean
  /** 完成时间 */
  accomplished?: string
  /** 所属分组原始引用 */
  commongroup?: TbTestcaseCommongroupRef
  /** 所属直接分组名（模块） */
  module: string
  /** 所属顶层分组名 */
  group: string
  /** 完整分组路径名称 */
  groupPath: string[]
  /** 完整分组路径 ID */
  groupIds: string[]
  /** 标签 ID 列表 */
  tagIds?: string[]
  /** 来源用例库基础用例 ID */
  fromHubTestcaseId?: string
  /** 场景字段配置 ID */
  sfcId?: string
  /** 所属测试计划 ID */
  testplanId?: string
}

/** 查询测试计划列表参数。 */
export interface ListTestplansOptions {
  /** 是否包含已暂停/挂起的测试计划 */
  includeSuspended?: boolean
  /** 单页大小（默认 100） */
  pageSize?: number
  /** 操作人 ID 覆盖（可选） */
  operatorId?: string
}

/** 查询测试计划执行用例参数。 */
export interface QueryTestplanTestcasesOptions {
  /** 单页大小（默认 100） */
  pageSize?: number
  /** 操作人 ID 覆盖（可选） */
  operatorId?: string
}

/** 查询测试计划执行用例结果。 */
export interface QueryTestplanTestcasesResult {
  testcases: TbTestcase[]
  /** 服务端报告的总数（若有） */
  totalSize?: number
  /** 达到翻页上限被截断时为 true */
  truncated: boolean
}

/** 获取测试计划分组树结果。 */
export interface TestplanGroupsResult {
  groups: TbTestcaseGroup[]
  groupMap: Map<string, TbTestcaseGroup>
  /** groupId -> 从根到当前节点的分组名路径 */
  pathById: Map<string, string[]>
}

/** 关联执行用例与缺陷任务入参。 */
export interface LinkTestcaseToTaskParams {
  projectId: string
  testplanId: string
  testcaseId: string
  taskId: string
  operatorId?: string
}

/** 关联执行用例与缺陷任务结果。 */
export interface LinkTestcaseToTaskResult {
  linkMethod: 'testcase_objectlink' | 'task_objectlink_fallback'
  objectlinkId?: string
  fallbackReason?: string
}
