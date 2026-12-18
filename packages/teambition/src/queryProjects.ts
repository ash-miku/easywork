import { request } from './request'
import { readPaged, assertPageCode } from './pagedResponse'
import type { RequestFn } from './listUserJoinedProjectIds'

/** 查询选项。 */
export interface QueryProjectsOptions {
  /** 项目 ID 集合（逗号拼接传递，用于批量反查名称/前缀） */
  projectIds?: string[]
  /** 项目名字模糊匹配 */
  name?: string
  /** 每页长度（自动翻页用，默认 100） */
  pageSize?: number
}

/** 项目精简信息。 */
export interface TbProject {
  id: string
  name: string
  /** 任务短编号前缀（如 LTNQ，短编号 = 前缀 + '-' + uniqueId） */
  uniqueIdPrefix?: string
  isArchived?: boolean
  isTemplate?: boolean
}

const MAX_PAGES = 20

/** 提取项目精简项（缺 id/name 丢弃）。 */
function pickProject(raw: Record<string, unknown>): TbProject | null {
  const id = raw.id !== undefined ? String(raw.id) : ''
  const name = raw.name !== undefined ? String(raw.name) : ''
  if (!id || !name) return null
  return {
    id,
    name,
    uniqueIdPrefix: raw.uniqueIdPrefix !== undefined ? String(raw.uniqueIdPrefix) : undefined,
    // 兼容布尔与 0/1 数字两种返回形态
    isArchived: raw.isArchived === true || raw.isArchived === 1,
    isTemplate: raw.isTemplate === true || raw.isTemplate === 1,
  }
}

/**
 * 查询项目（GET /v3/project/query），自动翻页拉全量。
 * @param opts 过滤（projectIds 批量 / name 模糊）
 * @param requestFn 可选，请求函数注入（测试用）
 * @returns 项目精简列表
 */
export const queryProjects = async (
  opts?: QueryProjectsOptions,
  requestFn: RequestFn = request,
): Promise<TbProject[]> => {
  const pageSize = opts?.pageSize && opts.pageSize > 0 ? opts.pageSize : 100
  const projects: TbProject[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({ pageSize: String(pageSize) })
    if (opts?.projectIds?.length) params.set('projectIds', opts.projectIds.join(','))
    if (opts?.name) params.set('name', opts.name)
    if (pageToken) params.set('pageToken', pageToken)

    const { code, result, nextPageToken } = readPaged(
      await requestFn(`/v3/project/query?${params.toString()}`),
    )
    assertPageCode(code, '项目查询')
    for (const row of result) {
      const p = pickProject(row)
      if (p) projects.push(p)
    }
    pageToken = typeof nextPageToken === 'string' ? nextPageToken : ''
    if (!pageToken) break
  }

  return projects
}
