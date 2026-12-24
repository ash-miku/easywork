/**
 * 为测试计划执行用例发表纯文本评论（原子工具核心函数）。
 */
import {
  addTestcaseComment,
  listUserJoinedProjectIds,
  queryProjects,
  type TbProject,
} from '@easywork/teambition'
import { resolveProjectId } from '../utils/resolveProjectId'

/** addTestcaseComment 工具入参。 */
export interface AddTestcaseCommentToolOptions {
  /** 必填。项目 ID 或项目短编号前缀（如 OYUZ） */
  projectId: string
  /** 必填。测试计划 ID */
  testplanId: string
  /** 必填。执行用例 ID */
  testcaseId: string
  /** 必填。纯文本评论内容（1~10000 字符；OpenAPI 不支持附件与读取评论） */
  content: string
}

/** 依赖注入（单元测试用）。 */
export interface AddTestcaseCommentDeps {
  addTestcaseComment: (
    projectId: string,
    testplanId: string,
    testcaseId: string,
    content: string,
  ) => Promise<unknown>
  listUserJoinedProjectIds: () => Promise<string[]>
  queryProjects: (opts?: { projectIds?: string[] }) => Promise<TbProject[]>
}

const DEFAULT_DEPS: AddTestcaseCommentDeps = {
  addTestcaseComment,
  listUserJoinedProjectIds,
  queryProjects,
}

/**
 * 为执行用例发表纯文本评论核心函数。
 * @param options 参数
 * @param deps 可选，依赖注入（单测用）
 */
export async function addTestcaseCommentTool(
  options: AddTestcaseCommentToolOptions,
  deps: AddTestcaseCommentDeps = DEFAULT_DEPS,
): Promise<unknown> {
  const { projectId } = await resolveProjectId(options.projectId, {}, deps)
  const testplanId = String(options.testplanId ?? '').trim()
  const testcaseId = String(options.testcaseId ?? '').trim()
  const content = String(options.content ?? '').trim()
  if (!testplanId) throw new Error('缺少必填参数：testplanId')
  if (!testcaseId) throw new Error('缺少必填参数：testcaseId')
  if (!content) throw new Error('缺少必填参数：content（评论正文）')

  console.error(
    `addTestcaseComment projectId=${projectId} testplanId=${testplanId} testcaseId=${testcaseId} len=${content.length}`,
  )
  const result = await deps.addTestcaseComment(projectId, testplanId, testcaseId, content)
  return {
    ok: true,
    projectId,
    testplanId,
    testcaseId,
    result,
  }
}
