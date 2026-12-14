import { getGitlabConfig } from './config'

/** GitLab MR 列表查询作用域。 */
export type MergeRequestScope = 'created_by_me' | 'assigned_to_me' | 'all'

/** GitLab MR 状态过滤。 */
export type MergeRequestState = 'opened' | 'closed' | 'locked' | 'merged' | 'all'

/** GitLab MR 排序字段。 */
export type MergeRequestOrderBy = 'created_at' | 'updated_at'

/** GitLab MR 排序方向。 */
export type MergeRequestSort = 'asc' | 'desc'

/** MR 列表查询参数。 */
export interface ListMergeRequestsOptions {
  /** 指定 GitLab 项目 ID 或路径（如 "54" 或 "execution-platform/package"）；缺省查跨项目全部 */
  projectId?: string | number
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
  /** 最多返回条数（默认 50，范围 1..200） */
  limit?: number
}

/** MR 作者/评审人概要。 */
export interface MergeRequestUserSummary {
  id: number
  name: string
  username: string
}

/** 列表返回的精简 MR 信息。 */
export interface MergeRequestSummary {
  iid: number
  project_id: number
  project: string
  title: string
  state: string
  draft: boolean
  source_branch: string
  target_branch: string
  author?: MergeRequestUserSummary
  assignees: MergeRequestUserSummary[]
  merge_status?: string
  has_conflicts?: boolean
  blocking_discussions_resolved?: boolean
  user_notes_count?: number
  created_at?: string
  updated_at?: string
  web_url: string
}

/** MR 列表查询返回结果。 */
export interface ListMergeRequestsResult {
  items: MergeRequestSummary[]
  count: number
  total?: number
  hasMore: boolean
}

/** 依赖注入（用于测试 mock）。 */
export interface ListMergeRequestsDeps {
  getGitlabConfig?: typeof getGitlabConfig
  fetcher?: typeof fetch
}

interface RawGitlabUser {
  id?: number
  name?: string
  username?: string
}

interface RawGitlabMergeRequest {
  iid: number
  project_id: number
  title: string
  state: string
  draft?: boolean
  work_in_progress?: boolean
  source_branch: string
  target_branch: string
  author?: RawGitlabUser | null
  assignees?: RawGitlabUser[] | null
  assignee?: RawGitlabUser | null
  references?: { full?: string } | null
  merge_status?: string
  has_conflicts?: boolean
  blocking_discussions_resolved?: boolean
  user_notes_count?: number
  created_at?: string
  updated_at?: string
  web_url?: string
}

const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200
const MAX_PER_PAGE = 100

/** 规范化 GitLab projectId：含 '/' 的未编码路径自动 URL 编码，数字或已编码字符串原样保留。 */
export function encodeProjectId(projectId: string | number): string {
  const raw = String(projectId).trim()
  if (!raw) throw new Error('projectId 不能为空')
  return raw.includes('/') ? encodeURIComponent(raw) : raw
}

/** 从 references.full 或 web_url 提取项目路径（如 execution-platform/package）。 */
function extractProjectPath(mr: RawGitlabMergeRequest): string {
  const fullRef = mr.references?.full
  if (fullRef) {
    const bangIdx = fullRef.lastIndexOf('!')
    if (bangIdx > 0) return fullRef.slice(0, bangIdx)
  }
  if (mr.web_url) {
    try {
      const pathname = new URL(mr.web_url).pathname
      const marker = '/-/merge_requests/'
      const idx = pathname.indexOf(marker)
      if (idx > 1) return pathname.slice(1, idx)
    } catch {
      // ignore invalid URL
    }
  }
  return String(mr.project_id)
}

function toUserSummary(user?: RawGitlabUser | null): MergeRequestUserSummary | undefined {
  if (!user || typeof user.id !== 'number') return undefined
  return {
    id: user.id,
    name: String(user.name ?? ''),
    username: String(user.username ?? ''),
  }
}

function toMergeRequestSummary(mr: RawGitlabMergeRequest): MergeRequestSummary {
  const author = toUserSummary(mr.author)
  const rawAssignees = Array.isArray(mr.assignees) ? mr.assignees : mr.assignee ? [mr.assignee] : []
  const assignees = rawAssignees
    .map((u) => toUserSummary(u))
    .filter((u): u is MergeRequestUserSummary => u !== undefined)

  return {
    iid: mr.iid,
    project_id: mr.project_id,
    project: extractProjectPath(mr),
    title: mr.title,
    state: mr.state,
    draft: Boolean(mr.draft ?? mr.work_in_progress ?? false),
    source_branch: mr.source_branch,
    target_branch: mr.target_branch,
    ...(author ? { author } : {}),
    assignees,
    ...(mr.merge_status !== undefined ? { merge_status: mr.merge_status } : {}),
    ...(mr.has_conflicts !== undefined ? { has_conflicts: mr.has_conflicts } : {}),
    ...(mr.blocking_discussions_resolved !== undefined
      ? { blocking_discussions_resolved: mr.blocking_discussions_resolved }
      : {}),
    ...(mr.user_notes_count !== undefined ? { user_notes_count: mr.user_notes_count } : {}),
    ...(mr.created_at !== undefined ? { created_at: mr.created_at } : {}),
    ...(mr.updated_at !== undefined ? { updated_at: mr.updated_at } : {}),
    web_url: mr.web_url ?? '',
  }
}

/**
 * 查询 GitLab Merge Request 列表（支持跨全部项目或指定单个项目，自动翻页至 limit）。
 * @param options 查询与筛选选项
 * @param deps 可选依赖注入（测试用）
 * @returns { items, count, total?, hasMore }
 */
export const listMergeRequests = async (
  options: ListMergeRequestsOptions = {},
  deps: ListMergeRequestsDeps = {},
): Promise<ListMergeRequestsResult> => {
  const rawLimit = options.limit ?? DEFAULT_LIMIT
  if (!Number.isFinite(rawLimit) || rawLimit < 1) {
    throw new Error(`limit 必须是正整数：${options.limit}`)
  }
  const limit = Math.min(Math.floor(rawLimit), MAX_LIMIT)

  const configFn = deps.getGitlabConfig ?? getGitlabConfig
  const fetchFn = deps.fetcher ?? fetch
  const { API_BASE, TOKEN } = await configFn()

  const endpoint =
    options.projectId !== undefined && String(options.projectId).trim() !== ''
      ? `${API_BASE}/projects/${encodeProjectId(options.projectId)}/merge_requests`
      : `${API_BASE}/merge_requests`

  const baseParams = new URLSearchParams()
  baseParams.set('scope', options.scope ?? 'created_by_me')
  baseParams.set('state', options.state ?? 'opened')
  baseParams.set('order_by', options.orderBy ?? 'updated_at')
  baseParams.set('sort', options.sort ?? 'desc')
  if (options.search) baseParams.set('search', options.search)
  if (options.sourceBranch) baseParams.set('source_branch', options.sourceBranch)
  if (options.targetBranch) baseParams.set('target_branch', options.targetBranch)
  if (options.authorUsername) baseParams.set('author_username', options.authorUsername)
  if (options.assigneeUsername) baseParams.set('assignee_username', options.assigneeUsername)

  const items: MergeRequestSummary[] = []
  let page = 1
  let total: number | undefined
  let hasMore = false

  while (items.length < limit) {
    const remaining = limit - items.length
    const perPage = Math.min(MAX_PER_PAGE, remaining)
    const params = new URLSearchParams(baseParams)
    params.set('per_page', String(perPage))
    params.set('page', String(page))

    const res = await fetchFn(`${endpoint}?${params.toString()}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${TOKEN}` },
    })

    if (!res.ok) {
      const text = await res.text()
      throw new Error(`查询 MR 列表失败：${res.status} ${res.statusText} - ${text}`)
    }

    const totalHeader = res.headers.get('x-total')
    if (totalHeader && /^\d+$/.test(totalHeader)) {
      total = Number(totalHeader)
    }

    const batch = (await res.json()) as RawGitlabMergeRequest[]
    for (const mr of batch) {
      items.push(toMergeRequestSummary(mr))
      if (items.length >= limit) break
    }

    const nextPageHeader = res.headers.get('x-next-page')
    const nextPage = nextPageHeader && /^\d+$/.test(nextPageHeader) ? Number(nextPageHeader) : 0

    if (items.length >= limit) {
      hasMore = nextPage > 0 || (total !== undefined && total > items.length)
      break
    }

    if (nextPage > page && batch.length > 0) {
      page = nextPage
    } else {
      hasMore = false
      break
    }
  }

  return {
    items,
    count: items.length,
    ...(total !== undefined ? { total } : {}),
    hasMore,
  }
}
