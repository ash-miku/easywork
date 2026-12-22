import { request } from './request'
import { readPaged, assertPageCode } from './pagedResponse'
import type { RequestFn } from './listUserJoinedProjectIds'

/** 下拉/多选自定义字段选项定义。 */
export interface CustomfieldChoice {
  id: string
  value: string
}

/** 项目自定义字段定义（含 id/name/type 及可选下拉选项 choices）。 */
export interface CustomfieldDefinition {
  id: string
  name: string
  type: string
  choices?: CustomfieldChoice[]
}

/** 搜索选项：cfIds 精确查字段定义，q 按名称过滤。 */
export interface SearchCustomfieldsOptions {
  cfIds?: string[]
  q?: string
}

const MAX_PAGES = 20

/** 提取单条自定义字段定义（缺 id/name 丢弃）。 */
function pickCustomfield(raw: Record<string, unknown>): CustomfieldDefinition | null {
  const id = raw.id !== undefined ? String(raw.id) : ''
  const name = raw.name !== undefined ? String(raw.name) : ''
  const type = raw.type !== undefined ? String(raw.type) : ''
  if (!id || !name) return null

  const rawChoices = Array.isArray(raw.choices)
    ? (raw.choices as Array<Record<string, unknown>>)
    : []
  const choices: CustomfieldChoice[] = rawChoices
    .map((c) => ({
      id: c.id !== undefined ? String(c.id) : '',
      value: String(c.value ?? c.title ?? ''),
    }))
    .filter((c) => c.id && c.value)

  return {
    id,
    name,
    type,
    ...(choices.length > 0 ? { choices } : {}),
  }
}

/**
 * 搜索项目自定义字段定义（自动翻页拉全量，避免超过默认 50 条被截断）。
 * GET /v3/project/{projectId}/customfield/search
 * @param projectId 项目 ID
 * @param options 可选过滤（cfIds / q）
 * @param operatorId 查询人 ID（可选）
 * @param requestFn 可选，请求函数注入（测试用）
 * @returns 字段定义列表（提取 id/name/type 及非空 choices）
 */
export const searchCustomfields = async (
  projectId: string,
  options?: SearchCustomfieldsOptions,
  operatorId?: string,
  requestFn?: RequestFn,
): Promise<CustomfieldDefinition[]> => {
  if (!projectId) {
    throw new Error('projectId 不能为空')
  }

  const doRequest: RequestFn =
    requestFn ?? ((path) => request(path, operatorId ? { operatorId } : undefined))

  const fields: CustomfieldDefinition[] = []
  let pageToken = ''

  for (let i = 0; i < MAX_PAGES; i++) {
    const params = new URLSearchParams({ pageSize: '100' })
    if (options?.cfIds?.length) params.set('cfIds', options.cfIds.join(','))
    if (options?.q) params.set('q', options.q)
    if (pageToken) params.set('pageToken', pageToken)

    const { code, result, nextPageToken } = readPaged(
      await doRequest(`/v3/project/${projectId}/customfield/search?${params.toString()}`),
    )
    assertPageCode(code, '项目自定义字段查询')
    for (const row of result) {
      const cf = pickCustomfield(row)
      if (cf) fields.push(cf)
    }
    pageToken = typeof nextPageToken === 'string' ? nextPageToken : ''
    if (!pageToken) break
  }

  return fields
}
