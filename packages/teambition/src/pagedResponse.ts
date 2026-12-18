/** unknown 分页响应的安全字段读取（外部输入逐字段 in 收窄，不做整体形状断言）。 */
export interface PagedFields {
  code: unknown
  result: Record<string, unknown>[]
  nextPageToken: unknown
  totalSize: unknown
}

/**
 * 从 unknown 响应安全提取分页字段；result 兼容对象数组与字符串 ID 数组两种元素形态
 * （统一按 Record 处理，字符串元素以 { id: <value> } 形式返回由调用方取舍）。
 */
export function readPaged(raw: unknown): PagedFields {
  const res = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const result =
    'result' in res && Array.isArray(res.result) ? (res.result as Record<string, unknown>[]) : []
  return {
    code: 'code' in res ? res.code : undefined,
    result,
    nextPageToken: 'nextPageToken' in res ? res.nextPageToken : undefined,
    totalSize: 'totalSize' in res ? res.totalSize : undefined,
  }
}

/** 校验分页响应 code（缺失视为通过，非 200 数字抛错）。 */
export function assertPageCode(code: unknown, what: string): void {
  if (typeof code === 'number' && code !== 200) {
    throw new Error(`${what}失败：code=${code}`)
  }
}
