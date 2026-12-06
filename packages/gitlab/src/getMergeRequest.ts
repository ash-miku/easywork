import { getGitlabConfig } from './config'
import type { MergeRequestInfo } from './types'

/**
 * 查询指定项目某个 Merge Request 的关键信息。
 * @param projectId GitLab 项目 ID
 * @param mrIid MR 内部编号
 * @returns { state, title, target_branch, source_branch }
 */
export const getMergeRequest = async (
  projectId: string,
  mrIid: string | number,
): Promise<MergeRequestInfo> => {
  const { API_BASE, TOKEN } = await getGitlabConfig()
  const res = await fetch(`${API_BASE}/projects/${projectId}/merge_requests/${mrIid}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${TOKEN}` },
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`查询 MR 信息失败：${res.status} ${res.statusText} - ${text}`)
  }

  const data = (await res.json()) as MergeRequestInfo
  const { state, title, target_branch, source_branch, description, web_url } = data
  return {
    state,
    title,
    target_branch,
    source_branch,
    ...(description !== undefined ? { description } : {}),
    ...(web_url !== undefined ? { web_url } : {}),
  }
}
