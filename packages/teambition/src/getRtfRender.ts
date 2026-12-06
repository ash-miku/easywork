import { request } from './request'
import type { TbRtfRenderEntry } from './types'

/** 缺陷原因和修复方案 customfield id（仅 bug 类型任务有此字段） */
export const DEFECT_REASON_CFID = '6752956d1e0a93ec36f426b1'

/**
 * 批量获取任务的富文本字段内容（渲染为 html + 含预签名图片 URL 的 rtfValueToken）。
 * @param rtfFields 富文本字段标识列表，每项格式为 `${taskId}:note` 或 `${taskId}:cf:${cfId}`
 * @returns result 条目列表；空入参直接返回空数组
 */
export const getRtfRenders = async (rtfFields: string[]): Promise<TbRtfRenderEntry[]> => {
  const fields = rtfFields.map((s) => s.trim()).filter(Boolean)
  if (fields.length === 0) return []

  const data = await request<{ result?: TbRtfRenderEntry[] }>(
    `/v3/task/rtf/render?rtfFields=${encodeURIComponent(fields.join(','))}`,
  )
  return Array.isArray(data?.result) ? data.result : []
}

/**
 * 获取任务的富文本字段内容（渲染为 html）。
 * rtfField 为 taskId 之后的部分：自定义字段为 `cf:<cfId>`，任务描述为 `note`。
 * @param taskId 任务长 id
 * @param rtfField 富文本字段标识（如 `cf:6752956d...` 或 `note`）
 * @returns result 条目（rtfValueToken 内含 attachments 等图片下载信息）；无内容时返回 null
 */
export const getRtfRender = async (
  taskId: string,
  rtfField: string,
): Promise<TbRtfRenderEntry | null> => {
  if (!taskId || !rtfField) {
    throw new Error('taskId 和 rtfField 不能为空')
  }

  const list = await getRtfRenders([`${taskId}:${rtfField}`])
  return list[0] ?? null
}

/**
 * 获取 bug 任务的「缺陷原因和修复方案」富文本（getRtfRender 的业务封装）。
 * @param taskId 任务长 id
 */
export const getDefectReason = (taskId: string): Promise<TbRtfRenderEntry | null> =>
  getRtfRender(taskId, `cf:${DEFECT_REASON_CFID}`)

/**
 * 获取任务的「任务描述」富文本（getRtfRender 的业务封装，rtfField=note）。
 * @param taskId 任务长 id
 */
export const getTaskNote = (taskId: string): Promise<TbRtfRenderEntry | null> =>
  getRtfRender(taskId, 'note')
