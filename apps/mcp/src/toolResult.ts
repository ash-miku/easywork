/**
 * 工具返回封装 —— MCP 工具进程内直接调用脚本核心函数，无子进程。
 *
 * 返回约定（单层 JSON，替代旧 spawn 时代的双层 {ok,code,stdout,stderr}）：
 *   成功：{ ok: true, data: <核心函数返回值> }
 *   失败：{ ok: false, error: <message> }（isError: true，agent 可读到原因）
 * 业务性失败（如门禁不通过、覆盖校验未过）由核心函数以返回值表达（ok:false 语义在 data 内），
 * 只有意外异常走 fail()。
 */
import { isMediaResult, type McpImageAttachment } from './cli/utils/imageFetch'

/** MCP 工具返回的单个内容块（文本或原生多模态图片）。 */
export type ToolContentBlock =
  { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

export type ToolResult = { content: ToolContentBlock[] }

/** 原始文本返回（不经 JSON 封装）。 */
export function text(s: string): ToolResult {
  return { content: [{ type: 'text', text: s }] }
}

/** 成功结果：核心函数返回值序列化为 { ok: true, data }，可选附带原生 MCP 图片块。 */
export function ok(data: unknown, images?: McpImageAttachment[]): ToolResult {
  const content: ToolContentBlock[] = [{ type: 'text', text: JSON.stringify({ ok: true, data }) }]
  if (images && images.length > 0) {
    for (let i = 0; i < images.length; i++) {
      const img = images[i]!
      if (img.label) {
        content.push({ type: 'text', text: `[图片 #${i + 1}] ${img.label}` })
      }
      content.push({ type: 'image', data: img.data, mimeType: img.mimeType })
    }
  }
  return { content }
}

/** 异常 → isError 结果（而非让协议层报错，便于 agent 看到原因）。 */
export function fail(err: unknown): ToolResult & { isError: true } {
  const message = err instanceof Error ? err.message : String(err)
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: message }) }],
    isError: true,
  }
}

/** 域工具统一封装：核心函数成功 → ok(data[, images])；抛错 → fail(err)。 */
export async function call(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    const res = await fn()
    if (isMediaResult(res)) {
      return ok(res.data, res.images)
    }
    return ok(res)
  } catch (err) {
    return fail(err)
  }
}
