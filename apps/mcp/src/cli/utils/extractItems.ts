/** 兼容 {result:[...]} 与裸数组，安全提取条目数组（外部输入 in 收窄，无效形态返回空数组）。 */
export function extractItems(raw: unknown): Record<string, unknown>[] {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && 'result' in raw && Array.isArray(raw.result)) {
    return raw.result as Record<string, unknown>[]
  }
  return []
}
