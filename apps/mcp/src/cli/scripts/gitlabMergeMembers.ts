/**
 * gitlabMergeMembers — 列出 GitLab 项目中有合并权限（Maintainer/Owner）的成员。
 *
 * 支持显式传 projectId，缺省从当前仓库 git origin 解析；成员列表每次回源拉取（不缓存）。
 */
import { getMergeMembers } from '@easywork/gitlab'
import { resolveOrEncodeGitlabProjectId } from '../utils/getGitlabProjectId'

/**
 * 列出项目中有合并权限的成员。
 * @param projectId 可选：GitLab 项目 ID 或项目路径（缺省从当前仓库 git origin 解析）
 * @returns 成员列表（id/username/name 等，形态由 @easywork/gitlab 决定）
 */
export async function listMergeMembers(projectId?: string | number): Promise<unknown> {
  const resolved = resolveOrEncodeGitlabProjectId(projectId)
  console.error(`projectId : ${resolved}`)
  return getMergeMembers(resolved)
}
