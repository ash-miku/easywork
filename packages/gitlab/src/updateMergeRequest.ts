import { getGitlabConfig } from './config'
import type { MergeMember, MergeRequestInfo } from './types'

/** MR 状态变更事件。 */
export type MergeRequestStateEvent = 'close' | 'reopen'

/** 更新 MR 请求载荷（对应 GitLab PUT /projects/:id/merge_requests/:merge_request_iid）。 */
export interface UpdateMergeRequestPayload {
  title?: string
  description?: string
  assignee_id?: number
  assignee_ids?: number[]
  reviewer_ids?: number[]
  target_branch?: string
  squash?: boolean
  remove_source_branch?: boolean
  labels?: string
  state_event?: MergeRequestStateEvent
}

/** 更新 MR 返回结果。 */
export interface UpdatedMergeRequest extends MergeRequestInfo {
  iid: number
  project_id?: number
}

/** 可选依赖注入（单测用）。 */
export interface UpdateMergeRequestDeps {
  getGitlabConfig?: typeof getGitlabConfig
  fetcher?: typeof fetch
}

function encodeProject(projectId: string | number): string {
  const raw = String(projectId).trim()
  if (!raw) throw new Error('projectId 不能为空')
  return raw.includes('/') ? encodeURIComponent(raw) : raw
}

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
 * 更新指定项目的 Merge Request（PUT /api/v4/projects/:id/merge_requests/:merge_request_iid）。
 * 仅提交显式传入的字段，未传字段保持原值不变。
 * @param projectId GitLab 项目 ID 或项目路径
 * @param mrIid MR 项目内编号（正整数）
 * @param payload 待更新字段（至少一项）
 * @param deps 可选依赖注入（测试用）
 */
export const updateMergeRequest = async (
  projectId: string | number,
  mrIid: string | number,
  payload: UpdateMergeRequestPayload,
  deps: UpdateMergeRequestDeps = {},
): Promise<UpdatedMergeRequest> => {
  const encodedProject = encodeProject(projectId)
  const iid = Number(mrIid)
  if (!Number.isInteger(iid) || iid <= 0) {
    throw new Error(`mrIid 必须是正整数：${mrIid}`)
  }

  const body: Record<string, unknown> = {}
  if (payload.title !== undefined) body.title = payload.title
  if (payload.description !== undefined) body.description = payload.description
  if (payload.assignee_id !== undefined) body.assignee_id = payload.assignee_id
  if (payload.assignee_ids !== undefined) body.assignee_ids = payload.assignee_ids
  if (payload.reviewer_ids !== undefined) body.reviewer_ids = payload.reviewer_ids
  if (payload.target_branch !== undefined) body.target_branch = payload.target_branch
  if (payload.squash !== undefined) body.squash = payload.squash
  if (payload.remove_source_branch !== undefined) {
    body.remove_source_branch = payload.remove_source_branch
  }
  if (payload.labels !== undefined) body.labels = payload.labels
  if (payload.state_event !== undefined) body.state_event = payload.state_event

  if (Object.keys(body).length === 0) {
    throw new Error('至少需要提供一个待更新字段')
  }

  const loadConfig = deps.getGitlabConfig ?? getGitlabConfig
  const fetcher = deps.fetcher ?? fetch
  const { API_BASE, TOKEN } = await loadConfig()

  const res = await fetcher(`${API_BASE}/projects/${encodedProject}/merge_requests/${iid}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`更新 MR 失败：${res.status} ${res.statusText} - ${text}`)
  }

  const data = (await res.json()) as Record<string, unknown>
  const assignee = data.assignee === null ? null : pickMember(data.assignee)
  const assignees = pickMembers(data.assignees)
  const reviewers = pickMembers(data.reviewers)
  const removeSourceBranch =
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
    iid: typeof data.iid === 'number' ? data.iid : iid,
    ...(typeof data.project_id === 'number' ? { project_id: data.project_id } : {}),
    state: String(data.state ?? ''),
    title: String(data.title ?? ''),
    target_branch: String(data.target_branch ?? ''),
    source_branch: String(data.source_branch ?? ''),
    ...(typeof data.description === 'string' ? { description: data.description } : {}),
    ...(typeof data.web_url === 'string' ? { web_url: data.web_url } : {}),
    ...(data.assignee !== undefined ? { assignee } : {}),
    ...(assignees !== undefined ? { assignees } : {}),
    ...(reviewers !== undefined ? { reviewers } : {}),
    ...(typeof data.squash === 'boolean' ? { squash: data.squash } : {}),
    ...(removeSourceBranch !== undefined ? { remove_source_branch: removeSourceBranch } : {}),
    ...(labels !== undefined ? { labels } : {}),
  }
}
