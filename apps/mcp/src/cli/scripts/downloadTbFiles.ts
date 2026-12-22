/**
 * downloadTbFiles — 提取 Teambition 任务富文本字段的正文（markdown）与附件直链（不落盘）。
 *
 * 数据源：富文本渲染接口（getRtfRender）返回的 rtfValueToken——html 正文转 markdown
 * （html 直出太费 token），attachments（OSS 签名链接，内网地址已转公网）提取附件直链，
 * 覆盖任务描述（note）与 rtf 类型自定义字段（需求描述/缺陷原因等）。
 * 默认拉取全部富文本字段；可用 fields 指定。
 */
import {
  getTaskDetail,
  getRtfRender,
  extractRtfAttachments,
  parseRtfValueToken,
} from '@easywork/teambition'
import { htmlToMarkdown } from '../utils/htmlToMarkdown'

/** downloadTbFiles options。 */
export interface DownloadTbFilesOptions {
  /** 必填。任务短编号（形如 LTNQ-19995） */
  task: string
  /** 可选。逗号分隔的富文本字段（note / cf:<cfId> / 裸 cfId 自动补前缀）；缺省拉取 note + 全部 rtf 自定义字段 */
  fields?: string
}

/** 单个附件直链（下载由调用方自行完成）。 */
export interface TbFileLink {
  /** 文件名（优先取签名 URL 的 response-content-disposition，其次附件路径 basename） */
  name: string
  /** OSS 公网签名下载直链（有时效，获取后尽快下载） */
  url: string
  /** 来源富文本字段（note 或 cf:<cfId>） */
  field: string
}

/** downloadTbFiles 返回（逐字段正文与直链汇总）。 */
export interface DownloadTbFilesResult {
  taskId: string
  /** 请求过的富文本字段（归一化后） */
  fields: string[]
  /** 各富文本字段正文（markdown，html 已转换；空内容字段不产生条目） */
  contents: Array<{ field: string; content: string }>
  /** 附件直链列表（跨字段保持键序，name 重名不去重，由调用方落盘时自行处理） */
  files: TbFileLink[]
  /** 跳过项：字段 + 原因（渲染接口无内容等） */
  skipped: Array<{ field: string; reason: string }>
}

/** 依赖注入（测试替换用；缺省绑定 @easywork/teambition 实现）。 */
export interface DownloadTbFilesDeps {
  getDetail?: typeof getTaskDetail
  getRtfRender?: typeof getRtfRender
}

/**
 * 归一化字段列表：显式 fields 补 cf: 前缀（note 除外）；未指定时取 note + 全部 rtf 自定义字段。
 * @param fieldsRaw 用户传入的 fields（未传为 undefined）
 * @param customfields 任务详情里的自定义字段
 */
export const resolveFields = (
  fieldsRaw: string | undefined,
  customfields: Array<{ cfId?: string; type?: string }>,
): string[] => {
  if (fieldsRaw !== undefined && fieldsRaw !== null && String(fieldsRaw).trim() !== '') {
    return String(fieldsRaw)
      .split(',')
      .map((f) => f.trim())
      .filter(Boolean)
      .map((f) => (f === 'note' || f.startsWith('cf:') ? f : `cf:${f}`))
  }
  const rtfFields = customfields
    .filter((f) => f.type === 'rtf' && f.cfId)
    .map((f) => `cf:${f.cfId}`)
  return ['note', ...rtfFields]
}

/**
 * 提取任务富文本附件直链：查任务详情 → 解析 rtf 字段清单 → 逐字段调渲染接口提取直链。
 * 过程信息走 stderr；结果以返回值交给域层（不落盘，下载由调用方完成）。
 * @param options 见 DownloadTbFilesOptions
 * @returns 逐字段直链汇总（files/skipped）
 */
export async function downloadTbFiles(
  options: DownloadTbFilesOptions,
  deps: DownloadTbFilesDeps = {},
): Promise<DownloadTbFilesResult> {
  const task = String(options.task ?? '').trim()
  if (!task) {
    throw new Error('缺少必填参数：task（任务短编号，形如 LTNQ-19995）')
  }

  // 1. 查任务详情拿 taskId 与自定义字段
  const getDetail = deps.getDetail ?? getTaskDetail
  const render = deps.getRtfRender ?? getRtfRender
  const detail = (await getDetail(task)) as { result?: Record<string, unknown>[] }
  const task0 = detail?.result?.[0]
  if (!task0?.taskId) {
    throw new Error(`未命中任务：${task}`)
  }
  const taskId = String(task0.taskId)
  const customfields = (task0.customfields ?? []) as Array<{ cfId?: string; type?: string }>

  const fields = resolveFields(options.fields, customfields)
  console.error(`taskId : ${taskId}`)
  console.error(`字段   : ${fields.join(', ')}`)

  // 2. 逐字段：渲染接口拿 rtfValueToken → 正文转 markdown + 提取附件直链（顺序执行，字段间互不依赖）
  const result: DownloadTbFilesResult = { taskId, fields, contents: [], files: [], skipped: [] }
  for (const field of fields) {
    const entry = await render(taskId, field)
    if (!entry?.rtfValueToken) {
      result.skipped.push({ field, reason: '渲染接口无内容' })
      continue
    }
    const parsed = parseRtfValueToken(entry.rtfValueToken)
    const content = htmlToMarkdown(parsed?.html ?? '', {
      attachments: parsed?.attachments ?? {},
    })
    if (content) result.contents.push({ field, content })
    for (const item of extractRtfAttachments(parsed?.attachments ?? {})) {
      result.files.push({ name: item.localName, url: item.downloadUrl, field })
    }
  }

  console.error(
    `直链 ${result.files.length} 个` +
      (result.skipped.length ? `（无内容字段 ${result.skipped.length}）` : ''),
  )
  return result
}
