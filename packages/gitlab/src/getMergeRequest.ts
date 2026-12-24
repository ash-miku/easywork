import { getGitlabConfig } from './config'
import type { MergeMember, MergeRequestInfo } from './types'

function pickMember(raw: unknown): MergeMember | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'number') return null
  return {
    id: r.id,
    name: typeof r.name === 'string' ? r.name : '',
    username: typeof r.username === 'string' ? r.username : '',
  }
}

function pickMembers(raw: unknown): MergeMember[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.map(pickMember).filter((m): m is MergeMember => m !== null)
}

/**
 * 查询指定项目某个 Merge Request 的关键信息。
 * @param projectId GitLab 项目 ID
 * @param mrIid MR 内部编号
 * @returns { state, title, target_branch, source_branch, description?, web_url?, assignee?, assignees?, reviewers? }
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

  const data = (await res.json()) as Record<string, unknown>
  const state = String(data.state ?? '')
  const title = String(data.title ?? '')
  const target_branch = String(data.target_branch ?? '')
  const source_branch = String(data.source_branch ?? '')
  const description = typeof data.description === 'string' ? data.description : undefined
  const web_url = typeof data.web_url === 'string' ? data.web_url : undefined
  const assignee = data.assignee === null ? null : pickMember(data.assignee)
  const assignees = pickMembers(data.assignees)
  const reviewers = pickMembers(data.reviewers)
  const squash = typeof data.squash === 'boolean' ? data.squash : undefined
  const remove_source_branch =
    typeof data.force_remove_source_branch === 'boolean'
      ? data.force_remove_source_branch
      : typeof data.should_remove_source_branch === 'boolean'
        ? data.should_remove_source_branch
        : typeof data.remove_source_branch === 'boolean'
          ? data.remove_source_branch
          : undefined
  const labels = Array.isArray(data.labels)
    ? data.labels.filter((l): l is string => typeof l === 'string')
    : undefined

  return {
    state,
    title,
    target_branch,
    source_branch,
    ...(description !== undefined ? { description } : {}),
    ...(web_url !== undefined ? { web_url } : {}),
    ...(data.assignee !== undefined ? { assignee } : {}),
    ...(assignees !== undefined ? { assignees } : {}),
    ...(reviewers !== undefined ? { reviewers } : {}),
    ...(squash !== undefined ? { squash } : {}),
    ...(remove_source_branch !== undefined ? { remove_source_branch } : {}),
    ...(labels !== undefined ? { labels } : {}),
  }
}
