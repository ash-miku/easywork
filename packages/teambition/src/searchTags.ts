import { request } from './request'
import { readPaged, assertPageCode } from './pagedResponse'
import type { RequestFn } from './listUserJoinedProjectIds'

/** 项目标签精简定义。 */
export interface TbProjectTag {
  id: string
  name: string
  color?: string
  isArchived?: boolean
}

const MAX_PAGES = 20

/** 提取标签精简项（缺 id/name 丢弃）。 */
function pickTag(raw: Record<string, unknown>): TbProjectTag | null {
  const id = raw.id !== undefined ? String(raw.id) : ''
  const name = raw.name !== undefined ? String(raw.name) : ''
  if (!id || !name) return null
  return {
    id,
    name,
    ...(raw.color !== undefined && raw.color !== null ? { color: String(raw.color) } : {}),
    isArchived: raw.isArchived === true || raw.isArchived === 1,
  }
}

/**
 * 查询项目标签列表（GET /v3/project/{projectId}/tag/search），自动翻页拉全量。
 * @param projectId 项目 ID
 * @param requestFn 可选，请求函数注入（测试用）
 * @returns 项目标签精简列表
 */
export const searchProjectTags = async (
  projectId: string,
  requestFn: RequestFn = request,
): Promise<TbProjectTag[]> => {
  const pid = String(projectId ?? '').trim()
  if (!pid) {
    throw new Error('projectId 不能为空')
  }

  const tags: TbProjectTag[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({ pageSize: '100' })
    if (pageToken) params.set('pageToken', pageToken)

    const { code, result, nextPageToken } = readPaged(
      await requestFn(`/v3/project/${pid}/tag/search?${params.toString()}`),
    )
    assertPageCode(code, '项目标签查询')
    for (const row of result) {
      const tag = pickTag(row)
      if (tag) tags.push(tag)
    }
    pageToken = typeof nextPageToken === 'string' ? nextPageToken : ''
    if (!pageToken) break
  }

  return tags
}
