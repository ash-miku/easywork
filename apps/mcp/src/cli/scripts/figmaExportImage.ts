#!/usr/bin/env node
/**
 * figmaExportImage — 把 Figma 节点（通常是画板）渲染成图片下载到本地。
 *
 * GET /v1/images/:key（ids 逗号分隔批量）→ 逐个下载 S3 链接落盘 `.yunqudev/figma/<fileKey>/`。
 * 单个节点导出失败（images[id] === null）在结果里标注原因，不整体失败。
 */
import { mkdirSync, writeFile } from 'node:fs'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
import { request } from '@easywork/figma'
import { parseFigmaUrl } from './figmaToCode'
import { resolveProjectRoot } from '../utils/projectRoot'

/** 单节点导出结果。 */
export interface ExportedImage {
  nodeId: string
  /** 本地绝对路径；失败时为 undefined。 */
  file?: string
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
 * 核心：批量导出节点图片并落盘。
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

  const baseDir = resolve(resolveProjectRoot(), '.yunqudev', 'figma', fileKey)
  mkdirSync(baseDir, { recursive: true })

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
    const file = resolve(baseDir, `${id.replace(/:/g, '-')}.${format}`)
    try {
      const res = await download(link)
      if (!res.ok) {
        images.push({ nodeId: id, error: `图片下载失败 HTTP ${res.status}` })
        continue
      }
      const buf = Buffer.from(await res.arrayBuffer())
      await promisify(writeFile)(file, buf)
      images.push({ nodeId: id, file })
    } catch (err) {
      images.push({ nodeId: id, error: `图片下载失败：${(err as Error).message}` })
    }
  }
  return { images }
}
