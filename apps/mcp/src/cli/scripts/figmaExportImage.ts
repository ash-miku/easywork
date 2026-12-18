#!/usr/bin/env node
/**
 * figmaExportImage — 把 Figma 节点（通常是画板）渲染成图片，返回 base64 内容。
 *
 * GET /v1/images/:key（ids 逗号分隔批量）→ 逐个下载 S3 链接 buffer → base64 编码随结果返回，不落盘。
 * 单个节点导出失败（images[id] === null）在结果里标注原因，不整体失败。
 */
import { request } from '@easywork/figma'
import { parseFigmaUrl } from './figmaToCode'

/** 单节点导出结果。 */
export interface ExportedImage {
  nodeId: string
  /** 图片 MIME 类型（成功时存在）。 */
  mimeType?: string
  /** 图片内容（base64 编码）；失败时缺省。 */
  dataBase64?: string
  /** 失败原因（节点不可渲染 / 无权限 / 下载失败）。 */
  error?: string
}

/** figmaExportImage 入参。 */
export interface ExportOptions {
  /** Figma fileKey（与 url 二选一）。 */
  fileKey?: string
  /** Figma URL（含 fileKey）。 */
  url?: string
  /** 要导出的节点 id 列表（冒号或横线格式均可）。 */
  nodeIds: string[]
  /** 缩放倍数，默认 1，最大 4。 */
  scale?: number
  /** 图片格式，默认 png。 */
  format?: 'png' | 'jpg'
}

/**
 * 核心：批量导出节点图片，base64 内容直接返回。
 * @param opts fileKey/url + nodeIds + scale + format
 * @param fetcher Figma API 请求函数（测试注入用）
 * @param download 下载函数（默认全局 fetch，测试注入用）
 */
export async function figmaExportImage(
  opts: ExportOptions,
  fetcher: typeof request = request,
  download: typeof fetch = fetch,
): Promise<{ images: ExportedImage[] }> {
  let fileKey = opts.fileKey
  if (!fileKey && opts.url) fileKey = parseFigmaUrl(opts.url).fileKey
  if (!fileKey) throw new Error('缺少参数：必须传 url 或 fileKey')
  if (!opts.nodeIds?.length) throw new Error('缺少参数：必须传 nodeIds')

  const scale = Math.min(Math.max(opts.scale ?? 1, 1), 4)
  const format = opts.format ?? 'png'
  const ids = opts.nodeIds.map((id) => id.replace(/-/g, ':')).join(',')

  process.stderr.write(`正在导出图片：fileKey=${fileKey}, nodes=${opts.nodeIds.length}...\n`)
  const data = (await fetcher(`/images/${fileKey}`, {
    query: { ids, format, scale },
    timeout: 60000,
  })) as { images?: Record<string, string | null> }
  const imageMap = data.images ?? {}

  const images: ExportedImage[] = []
  for (const rawId of opts.nodeIds) {
    const id = rawId.replace(/-/g, ':')
    const link = imageMap[id]
    if (!link) {
      images.push({
        nodeId: id,
        error: 'Figma 未返回图片链接（节点不可渲染或无权限）',
      })
      continue
    }
    try {
      const res = await download(link)
      if (!res.ok) {
        images.push({ nodeId: id, error: `图片下载失败 HTTP ${res.status}` })
        continue
      }
      const buf = Buffer.from(await res.arrayBuffer())
      images.push({
        nodeId: id,
        mimeType: format === 'jpg' ? 'image/jpeg' : 'image/png',
        dataBase64: buf.toString('base64'),
      })
    } catch (err) {
      images.push({ nodeId: id, error: `图片下载失败：${(err as Error).message}` })
    }
  }
  return { images }
}
