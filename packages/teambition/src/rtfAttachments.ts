/**
 * Teambition 富文本附件下载（纯库，无 CLI 副作用）。
 *
 * 富文本渲染接口（getRtfRender）返回的 rtfValueToken 内含 attachments 映射
 * （{ 路径key: OSS 签名下载地址 }），覆盖任务描述/自定义字段中的内联图片与文件附件。
 * 签名地址可能指向 OSS 内网 endpoint（-internal.aliyuncs.com），本机下载前替换为公网域名。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { TbRtfRenderEntry } from './types'

/** 解析后的 rtfValueToken。 */
export interface ParsedRtfValueToken {
  /** 富文本 <article> html 片段 */
  html: string
  /** { 路径key: 签名下载地址 } */
  attachments: Record<string, string>
}

/** 单个附件的下载描述（本地文件名 + 公网签名下载地址）。 */
export interface RtfDownloadItem {
  localName: string
  downloadUrl: string
}

/** 附件下载报告。 */
export interface RtfDownloadReport {
  /** 成功项：绝对路径 + 字节数 */
  downloaded: Array<{ file: string; bytes: number }>
  /** 失败项：文件名 + 原因（单个失败不阻断其余下载） */
  failed: Array<{ file: string; reason: string }>
}

/**
 * 解析 rtfValueToken，提取富文本 html 与 attachments。
 * 兼容传入 JSON 字符串或已解析对象；attachments 兼容二次 JSON 编码的字符串形态。
 * @param rtfValueToken 渲染接口返回的 token
 * @returns 非法/空返回 null
 */
export const parseRtfValueToken = (
  rtfValueToken: string | ParsedRtfValueToken | null | undefined,
): ParsedRtfValueToken | null => {
  if (!rtfValueToken) return null
  try {
    const obj = typeof rtfValueToken === 'string' ? JSON.parse(rtfValueToken) : rtfValueToken
    if (!obj || typeof obj !== 'object') return null

    let attachments = obj.attachments ?? {}
    if (typeof attachments === 'string') {
      try {
        attachments = JSON.parse(attachments)
      } catch {
        attachments = {}
      }
    }
    return { html: obj.html ?? '', attachments: attachments ?? {} }
  } catch {
    return null
  }
}

/**
 * 从签名 URL 的 response-content-disposition 提取原始文件名（fileName*=UTF-8''... 形态）。
 * @param url 签名下载地址
 * @returns 原始文件名；无该参数或 decode 失败返回 null
 */
const pickDispositionName = (url: string): string | null => {
  // fileName*=UTF-8''<名> 在 URL 中 * 与 '' 均可能保持原样或百分号编码，两种形态都兼容
  const m = url.match(/fileName(?:\*|%2a)%3DUTF-8(?:%27%27|'')([^&]+)/i)
  if (!m) return null
  try {
    return decodeURIComponent(m[1]!)
  } catch {
    return null
  }
}

/**
 * 计算本地文件名：占用冲突时在扩展名前追加序号去重。
 * @param base 期望文件名（basename）
 * @param usedNames 已占用文件名集合
 */
const pickLocalName = (base: string, usedNames: Set<string>): string => {
  if (!usedNames.has(base)) {
    usedNames.add(base)
    return base
  }
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  for (let i = 1; ; i++) {
    const candidate = `${stem}-${i}${ext}`
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate)
      return candidate
    }
  }
}

/**
 * 从 attachments 提取全部下载项：OSS 内网地址替换为公网、
 * 文件名优先取 response-content-disposition（其次 attachment 路径 key 的 basename）。
 * 重名不去重（保持期望名），落盘时由 downloadTo 经 usedNames 统一改写。
 * @param attachments { 路径key: 签名下载地址 }
 * @returns 下载项列表（保持 attachments 键序）
 */
export const extractRtfAttachments = (attachments: Record<string, string>): RtfDownloadItem[] => {
  const result: RtfDownloadItem[] = []
  for (const [key, rawUrl] of Object.entries(attachments)) {
    // OSS 签名地址可能是内网 endpoint（本机不可达），替换为公网域名
    const downloadUrl = rawUrl.replace('-internal.aliyuncs.com', '.aliyuncs.com')
    const basename = (key.split('/').pop() || '').split('?')[0] || ''
    const localName =
      pickDispositionName(downloadUrl) || basename || `attachment-${result.length + 1}`
    result.push({ localName, downloadUrl })
  }
  return result
}

/**
 * 按 URL 下载文件到 dir。并发执行，单个失败只记录不阻断；localName 经 usedNames 去重。
 * @param dir 落盘目录（不存在则递归创建）
 * @param items 下载项列表
 * @param fetchFn 下载用 fetch（默认全局 fetch，测试注入）
 * @param usedNames 跨调用共享的已占用文件名集合（多批次写同一目录时防覆盖）
 * @returns 逐项下载报告；列表为空时报告为空
 */
export const downloadTo = async (
  dir: string,
  items: RtfDownloadItem[],
  fetchFn: typeof fetch = fetch,
  usedNames: Set<string> = new Set(),
): Promise<RtfDownloadReport> => {
  const report: RtfDownloadReport = { downloaded: [], failed: [] }
  if (items.length === 0) return report

  mkdirSync(dir, { recursive: true })
  await Promise.all(
    items.map(async (item) => {
      try {
        const res = await fetchFn(item.downloadUrl)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const body = Buffer.from(await res.arrayBuffer())
        const file = resolve(dir, pickLocalName(item.localName, usedNames))
        writeFileSync(file, body)
        report.downloaded.push({ file, bytes: body.byteLength })
      } catch (err) {
        report.failed.push({
          file: item.localName,
          reason: err instanceof Error ? err.message : String(err),
        })
      }
    }),
  )
  return report
}

/**
 * 下载富文本附件（内联图片与文件附件）到 dir。并发执行，单个失败只记录不阻断。
 * @param entry 富文本渲染结果（至少含 rtfValueToken）
 * @param dir 落盘目录（不存在则递归创建）
 * @param fetchFn 下载用 fetch（默认全局 fetch，测试注入）
 * @param usedNames 跨调用共享的已占用文件名集合（多字段写同一目录时防覆盖）
 * @returns 逐项下载报告；无附件时报告为空
 */
export const downloadRtfAttachments = async (
  entry: Pick<TbRtfRenderEntry, 'rtfValueToken'>,
  dir: string,
  fetchFn: typeof fetch = fetch,
  usedNames: Set<string> = new Set(),
): Promise<RtfDownloadReport> => {
  const parsed = parseRtfValueToken(entry?.rtfValueToken)
  const items = parsed ? extractRtfAttachments(parsed.attachments) : []
  return downloadTo(dir, items, fetchFn, usedNames)
}
