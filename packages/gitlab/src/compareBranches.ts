import { getGitlabConfig } from './config'
import type { MergeRequestCommit } from './getMergeRequestCommits'

export interface CompareBranchesResult {
  commits: MergeRequestCommit[]
}

/**
 * 比较两个分支，返回 from..to 之间的 commit 列表（GitLab repository compare API）。
 * @param projectId GitLab 项目 ID
 * @param from 基准分支（如目标分支）
 * @param to 比较分支（如源分支）
 * @returns 包含 commits 的比较结果
 */
export const compareBranches = async (
  projectId: string,
  from: string,
  to: string,
): Promise<CompareBranchesResult> => {
  const { API_BASE, TOKEN } = await getGitlabConfig()
  const query = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
  const res = await fetch(`${API_BASE}/projects/${projectId}/repository/compare?${query}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${TOKEN}` },
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`比较分支失败：${res.status} ${res.statusText} - ${text}`)
  }

  return (await res.json()) as CompareBranchesResult
}
