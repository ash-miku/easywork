#!/usr/bin/env node
/**
 * dingtalkDoc — 统一的钉钉文档获取工具，输出 Markdown 到 stdout。
 *
 * 用法：
 *   node dingtalkDoc.js <url或nodeId或文档名> [--out <路径>]
 *
 * 输入格式（自动识别）：
 *   - URL（nodes/{id}）→ 直接 export 导出
 *   - URL（dentryKey/docKey）→ 解析失败时报错提示用文档名
 *   - 裸 dentryUuid（20+ 位字母数字）→ 直接 export 导出
 *   - 文档名（含中文/空格/特殊字符）→ 搜索 → OSS 下载 → 不支持则降级 export
 *
 * 路径分流：
 *   - 在线文档 → export 转换（钉钉服务端转 Markdown，已清理 HTML 标签）
 *   - 钉盘上传文件 → OSS 原始下载（保留原始格式）
 */

import { exportDocToMarkdown, downloadFileByName } from '@easywork/dingtalk'
import { writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs'
import { dirname, join, isAbsolute, resolve } from 'node:path'
import {
  DEFAULT_MAX_IMAGE_BYTES,
  detectImageMime,
  extractImageUrls,
  fetchImagesBatch,
  withImages,
  type ImageMeta,
} from '../utils/imageFetch'

/** 判断输入是否为 URL。 */
function isUrl(input: string): boolean {
  return input.startsWith('http://') || input.startsWith('https://')
}

/** 判断输入是否为裸 dentryUuid（20+ 位纯字母数字，无空格）。 */
function isDentryUuid(input: string): boolean {
  return /^[A-Za-z0-9]{20,}$/.test(input.trim())
}

/** 从 URL 解析 dentryUuid。 */
function parseDentryUuidFromUrl(urlStr: string): string | null {
  const url = new URL(urlStr)
  const pathMatch = url.pathname.match(/nodes\/([A-Za-z0-9]+)/)
  if (pathMatch) return pathMatch[1]!
  return null
}

/** 构造输出文件绝对路径。 */
function resolveOutPath(out: string, fileName: string): string {
  if (existsSync(out) && statSync(out).isDirectory()) {
    return join(out, fileName)
  }
  return isAbsolute(out) ? out : resolve(out)
}

/** fetchDingtalkDoc 返回的文本载荷。 */
export interface FetchDingtalkDocPayload {
  savedPath?: string
  content?: string
  fileName: string
  isImage?: boolean
  mimeType?: string
  bytes?: number
  images?: ImageMeta[]
}

/**
 * 核心入口：获取钉钉文档内容（Markdown 或原始文件内容），可选拉取内嵌图片并以原生 MCP 图片块返回。
 * @param input URL（nodes/{id}）、裸 dentryUuid 或文档名
 * @param out 可选输出文件路径（目录或文件）；传入时写文件并返回 savedPath，不传时返回 content
 * @param options 可选配置（includeImages 默认 true）
 * @returns 文本载荷，或在包含已加载图片时返回 MediaResult
 */
export async function fetchDingtalkDoc(
  input: string,
  out?: string,
  options?: { includeImages?: boolean },
): Promise<unknown> {
  if (!input) throw new Error('缺少参数：必须传入钉钉文档 URL、dentryUuid 或文档名')
  const includeImages = options?.includeImages ?? true

  let content: string
  let fileName: string

  if (isUrl(input)) {
    const dentryUuid = parseDentryUuidFromUrl(input)
    if (dentryUuid) {
      process.stderr.write(`正在导出钉钉文档：${dentryUuid}...\n`)
      content = await exportDocToMarkdown(dentryUuid)
      fileName = `${dentryUuid}.md`
    } else {
      throw new Error(
        '该链接无法直接解析（缺少 nodes/{id} 路径）。' +
          '请使用文档名搜索，或从钉钉「复制链接」获取 nodes/{id} 格式的链接。',
      )
    }
  } else if (isDentryUuid(input)) {
    process.stderr.write(`正在导出钉钉文档：${input}...\n`)
    content = await exportDocToMarkdown(input)
    fileName = `${input}.md`
  } else {
    // 文档名 → 搜索 → OSS 下载（不支持则降级 export）
    process.stderr.write(`正在搜索文档："${input}"...\n`)
    const { name, buffer } = await downloadFileByName(input)
    fileName = name

    // 钉盘原始文件若本身就是图片：按二进制原样落盘/返回原生图片块，避免转 UTF-8 乱码
    const imageMime = detectImageMime(buffer, null, name)
    if (imageMime) {
      let savedPath: string | undefined
      if (out) {
        const outPath = resolveOutPath(out, fileName)
        mkdirSync(dirname(outPath), { recursive: true })
        writeFileSync(outPath, buffer)
        savedPath = outPath
        process.stderr.write(`已保存图片：${outPath} (${buffer.length} bytes)\n`)
      }
      const payload: FetchDingtalkDocPayload = {
        fileName,
        isImage: true,
        mimeType: imageMime,
        bytes: buffer.length,
        ...(savedPath ? { savedPath } : {}),
      }
      if (includeImages && buffer.length <= DEFAULT_MAX_IMAGE_BYTES) {
        return withImages(payload, [
          { data: buffer.toString('base64'), mimeType: imageMime, label: fileName },
        ])
      }
      if (includeImages && buffer.length > DEFAULT_MAX_IMAGE_BYTES) {
        payload.images = [
          {
            source: fileName,
            mimeType: imageMime,
            bytes: buffer.length,
            status: 'skipped',
            reason: `图片体积超限（${buffer.length} bytes > ${DEFAULT_MAX_IMAGE_BYTES}）`,
          },
        ]
      }
      return payload
    }

    content = buffer.toString('utf8')
  }

  // 拉取 Markdown 中引用的外链图片（钉钉导出的图片通常是临时 OSS 签名链接）
  let imageMetas: ImageMeta[] = []
  let imageAttachments: Awaited<ReturnType<typeof fetchImagesBatch>>['attachments'] = []
  if (includeImages) {
    const refs = extractImageUrls(content).filter((r) => /^https?:\/\//i.test(r.url))
    if (refs.length > 0) {
      const { attachments, metas } = await fetchImagesBatch(
        refs.map((r, idx) => ({
          url: r.url,
          source: r.alt || `doc-image-${idx + 1}`,
          label: `${fileName} - ${r.alt || `图片 ${idx + 1}`}`,
        })),
      )
      imageAttachments = attachments
      imageMetas = metas
    }
  }

  // out：保存到文件，返回路径；否则返回内容
  let payload: FetchDingtalkDocPayload
  if (out) {
    const outPath = resolveOutPath(out, fileName)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, content)
    process.stderr.write(`已保存：${outPath} (${content.length} 字符)\n`)
    payload = {
      savedPath: outPath,
      fileName,
      ...(imageMetas.length > 0 ? { images: imageMetas } : {}),
    }
  } else {
    payload = {
      content,
      fileName,
      ...(imageMetas.length > 0 ? { images: imageMetas } : {}),
    }
  }

  if (imageAttachments.length > 0) {
    return withImages(payload, imageAttachments)
  }
  return payload
}
