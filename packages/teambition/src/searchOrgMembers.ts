import { request } from './request'

export interface SearchOrgMembersOptions {
  /** 每页长度（默认服务端决定） */
  pageSize?: number
  /** 分页标（首次不填） */
  pageToken?: string
}

/** 企业成员精简信息（userId 供 tb_add_task_comment 的 mentionUserIds 使用）。 */
export interface OrgMember {
  userId: string
  name: string
  title?: string
  email?: string
  isDisabled?: number
}

/** 可注入的请求函数（测试用，签名同 request）。 */
export type RequestFn = (
  path: string,
  options?: { method?: string; body?: unknown; headers?: Record<string, string> },
) => Promise<unknown>

/**
 * 按姓名关键字搜索企业成员（GET /org/member/search，orgId/X-Tenant-Id 与鉴权由 request 封装注入）。
 * @param query 查询关键字（如成员姓名「江杰」）
 * @param opts 分页参数（pageSize / pageToken）
 * @param requestFn 可选，请求函数注入（测试用）
 * @returns 匹配成员列表（userId/name 等，缺 userId 或 name 的项被过滤）
 */
export const searchOrgMembers = async (
  query: string,
  opts?: SearchOrgMembersOptions,
  requestFn: RequestFn = request,
): Promise<OrgMember[]> => {
  const kw = String(query ?? '').trim()
  if (!kw) throw new Error('query 不能为空')

  const params = new URLSearchParams({ query: kw })
  if (opts?.pageSize) params.set('pageSize', String(opts.pageSize))
  if (opts?.pageToken) params.set('pageToken', opts.pageToken)

  const res = (await requestFn(`/org/member/search?${params.toString()}`)) as {
    result?: Record<string, unknown>[]
  }
  return (res?.result ?? [])
    .map((m) => ({
      userId: m.userId !== undefined ? String(m.userId) : '',
      name: m.name !== undefined ? String(m.name) : '',
      title: m.title !== undefined ? String(m.title) : undefined,
      email: m.email !== undefined ? String(m.email) : undefined,
      isDisabled: typeof m.isDisabled === 'number' ? m.isDisabled : undefined,
    }))
    .filter((m) => m.userId && m.name)
}
