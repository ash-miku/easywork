/**
 * listGitlabMRs — 查询 GitLab Merge Request 列表（默认跨全部项目，也支持限定当前仓库或指定 projectId）。
 */
import {
  listMergeRequests,
  type ListMergeRequestsResult,
  type MergeRequestOrderBy,
  type MergeRequestScope,
  type MergeRequestSort,
  type MergeRequestState,
} from '@easywork/gitlab'
import { encodeProjectId } from '@easywork/gitlab'
import { resolveGitlabProjectId } from '../utils/getGitlabProjectId'

/** 查询 MR 列表入参。 */
export interface ListGitlabMrsArgs {
  /** 指定 GitLab 项目 ID（如 "54"）或项目路径（如 "execution-platform/package"）；缺省按 currentProjectOnly 决定 */
  projectId?: string | number
  /** 是否仅查询当前仓库（按 git origin 定位）；默认 false（跨全部项目查询） */
  currentProjectOnly?: boolean
  /** 作用域（默认 created_by_me） */
  scope?: MergeRequestScope
  /** 状态过滤（默认 opened） */
  state?: MergeRequestState
  /** 按标题/描述搜索 */
  search?: string
  /** 按源分支过滤 */
  sourceBranch?: string
  /** 按目标分支过滤 */
  targetBranch?: string
  /** 按作者用户名过滤 */
  authorUsername?: string
  /** 按指派人用户名过滤 */
  assigneeUsername?: string
  /** 排序字段（默认 updated_at） */
  orderBy?: MergeRequestOrderBy
  /** 排序方向（默认 desc） */
  sort?: MergeRequestSort
  /** 最多返回条数（默认 50，最大 200） */
  limit?: number
}

/**
 * 查询 GitLab MR 列表核心函数。
 * @param args 查询筛选条件
 * @returns { items, count, total?, hasMore }
 */
export async function listGitlabMrs(
  args: ListGitlabMrsArgs = {},
): Promise<ListMergeRequestsResult> {
  let resolvedProjectId: string | undefined
  if (args.projectId !== undefined && String(args.projectId).trim() !== '') {
    resolvedProjectId = encodeProjectId(args.projectId)
  } else if (args.currentProjectOnly === true) {
    resolvedProjectId = resolveGitlabProjectId()
  }

  const scope = args.scope ?? 'created_by_me'
  const state = args.state ?? 'opened'
  console.error(
    `listGitlabMrs: project=${resolvedProjectId ?? 'ALL'} scope=${scope} state=${state}`,
  )

  return listMergeRequests({
    ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
    scope,
    state,
    ...(args.search ? { search: args.search } : {}),
    ...(args.sourceBranch ? { sourceBranch: args.sourceBranch } : {}),
    ...(args.targetBranch ? { targetBranch: args.targetBranch } : {}),
    ...(args.authorUsername ? { authorUsername: args.authorUsername } : {}),
    ...(args.assigneeUsername ? { assigneeUsername: args.assigneeUsername } : {}),
    ...(args.orderBy ? { orderBy: args.orderBy } : {}),
    ...(args.sort ? { sort: args.sort } : {}),
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
  })
}
