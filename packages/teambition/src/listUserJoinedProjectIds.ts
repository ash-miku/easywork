import { request } from './request'
import { readPaged, assertPageCode } from './pagedResponse'

/** 可注入的请求函数（测试用，签名同 request）。 */
export type RequestFn = (
  path: string,
  options?: { method?: string; body?: unknown; headers?: Record<string, string> },
) => Promise<unknown>

const MAX_PAGES = 20

/**
 * 获取当前操作人（x-operator-id，CLI 路径即登录用户）参与的项目 ID 列表。
 * GET /v3/project/user-joined，自动翻页拉全量。
 * @param requestFn 可选，请求函数注入（测试用）
 * @returns 项目 ID 列表
 */
export const listUserJoinedProjectIds = async (
  requestFn: RequestFn = request,
): Promise<string[]> => {
  const ids: string[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const path = pageToken
      ? `/v3/project/user-joined?pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
      : `/v3/project/user-joined?pageSize=100`
    const { code, result, nextPageToken } = readPaged(await requestFn(path))
    assertPageCode(code, '获取用户参与项目')
    // 该端点 result 为字符串 ID 数组；兼容对象形态（取 id 字段）
    for (const row of result) {
      const id =
        typeof row === 'object' && row !== null && row.id !== undefined
          ? String(row.id)
          : String(row)
      if (id) ids.push(id)
    }
    pageToken = typeof nextPageToken === 'string' ? nextPageToken : ''
    if (!pageToken) break
  }

  return ids
}
