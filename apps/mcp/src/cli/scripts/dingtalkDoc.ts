#!/usr/bin/env node
/**
 * dingtalkDoc — 统一的钉钉文档获取工具，返回 Markdown 内容。
 *
 * 输入格式（自动识别）：
 *   - 任意钉钉文档/钉盘/知识库 URL（含 /nodes/{id}、document/edit?docKey=...、document/preview?dentryKey=... 等，支持从分享文案中提取 URL）→ 自动解析 dentryUuid 后导出
 *   - 裸 dentryUuid（20+ 位字母数字）→ 直接导出
 *   - 裸 docKey / dentryKey（12–19 位字母数字）→ 优先走 API 解析 dentryUuid，失败则降级按文档名搜索
 *   - 文档名（含中文/空格/特殊字符）→ 搜索 → OSS 下载 → 不支持则降级 export
 *
 * 路径分流：
 *   - 在线文档 → export 转换（钉钉服务端转 Markdown，已清理 HTML 标签）
 *   - 钉盘上传文件 → OSS 原始下载（保留原始格式）
 */

import {
  exportDocToMarkdown,
  downloadFileByDentryUuid,
  downloadFileByName,
  resolveDocDentryUuid,
} from '@easywork/dingtalk'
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

/** fetchDingtalkDoc 的可注入依赖（便于单测隔离）。 */
export interface DingtalkDocDeps {
  resolveDocDentryUuid: (urlOrKey: string) => Promise<string>
  exportDocToMarkdown: (dentryUuid: string) => Promise<string>
  downloadFileByDentryUuid: (dentryUuid: string) => Promise<Buffer>
  downloadFileByName: (name: string) => Promise<{ name: string; buffer: Buffer }>
}

const DEFAULT_DEPS: DingtalkDocDeps = {
  resolveDocDentryUuid,
  exportDocToMarkdown,
  downloadFileByDentryUuid,
  downloadFileByName,
}

const AUTH_ERROR_MARKERS = [
  '未登录钉钉',
  '缺少 unionId',
  '未配置 brokerUrl',
  '获取钉钉企业 token 失败',
]

/** 从输入中提取第一个合法的 HTTP(S) URL（兼容直接贴链接或钉钉分享文案）。 */
export function extractUrlFromInput(input: string): string | null {
  const match = input.match(/https?:\/\/[^\s<>'"）】》」』，。；！？]+/i)
  if (!match) return null
  const candidate = match[0].replace(/[),.;!?"'>]+$/, '')
  try {
    return new URL(candidate).toString()
  } catch {
    return null
  }
}

/** 构造输出文件绝对路径。 */
function resolveOutPath(out: string, fileName: string): string {
  if (existsSync(out) && statSync(out).isDirectory()) {
    return join(out, fileName)
  }
  return isAbsolute(out) ? out : resolve(out)
}

function isAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return AUTH_ERROR_MARKERS.some((marker) => msg.includes(marker))
}

type DocSource =
  | { kind: 'markdown'; content: string; fileName: string }
  | { kind: 'buffer'; buffer: Buffer; fileName: string }

/**
 * 通过 dentryUuid 拉取内容：优先走在线文档 Markdown 导出，
 * 若服务端拒绝导出（常见于钉盘上传的附件/图片），降级走 OSS 原始下载。
 */
async function fetchByDentryUuid(dentryUuid: string, deps: DingtalkDocDeps): Promise<DocSource> {
  process.stderr.write(`正在导出钉钉文档：${dentryUuid}...\n`)
  try {
    const content = await deps.exportDocToMarkdown(dentryUuid)
    return { kind: 'markdown', content, fileName: `${dentryUuid}.md` }
  } catch (exportErr) {
    const msg = exportErr instanceof Error ? exportErr.message : String(exportErr)
    if (!msg.includes('提交钉钉文档导出失败') || /提交钉钉文档导出失败：401\b/.test(msg)) {
      throw exportErr
    }
    process.stderr.write('在线文档导出失败，尝试降级到钉盘 OSS 原始下载...\n')
    try {
      const buffer = await deps.downloadFileByDentryUuid(dentryUuid)
      return { kind: 'buffer', buffer, fileName: dentryUuid }
    } catch {
      throw exportErr
    }
  }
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
 * @param input 钉钉文档 URL（任意形态或含链接的分享文案）、裸 dentryUuid / docKey / dentryKey 或文档名
 * @param out 可选输出文件路径（目录或文件）；传入时写文件并返回 savedPath，不传时返回 content
 * @param options 可选配置（includeImages 默认 true）
 * @param deps 可选依赖注入（测试用）
 * @returns 文本载荷，或在包含已加载图片时返回 MediaResult
 */
export async function fetchDingtalkDoc(
  input: string,
  out?: string,
  options?: { includeImages?: boolean },
  deps: DingtalkDocDeps = DEFAULT_DEPS,
): Promise<unknown> {
  const trimmed = input?.trim()
  if (!trimmed) throw new Error('缺少参数：必须传入钉钉文档 URL、dentryUuid 或文档名')
  const includeImages = options?.includeImages ?? true

  let source: DocSource
  const extractedUrl = extractUrlFromInput(trimmed)

  if (extractedUrl) {
    const dentryUuid = await deps.resolveDocDentryUuid(extractedUrl)
    source = await fetchByDentryUuid(dentryUuid, deps)
  } else if (/^[A-Za-z0-9]{20,}$/.test(trimmed)) {
    // 裸 dentryUuid（20+ 位纯字母数字，无空格）
    source = await fetchByDentryUuid(trimmed, deps)
  } else if (/^[A-Za-z0-9]{12,19}$/.test(trimmed)) {
    // 可能是裸 docKey / dentryKey（通常 16 位），优先尝试解析；失败则降级按文档名搜索
    let resolvedUuid: string | null = null
    try {
      resolvedUuid = await deps.resolveDocDentryUuid(trimmed)
    } catch (err) {
      if (isAuthError(err)) throw err
    }
    if (resolvedUuid) {
      source = await fetchByDentryUuid(resolvedUuid, deps)
    } else {
      process.stderr.write(`正在搜索文档："${trimmed}"...\n`)
      const { name, buffer } = await deps.downloadFileByName(trimmed)
      source = { kind: 'buffer', buffer, fileName: name }
    }
  } else {
    // 文档名 → 搜索 → OSS 下载（不支持则降级 export）
    process.stderr.write(`正在搜索文档："${trimmed}"...\n`)
    const { name, buffer } = await deps.downloadFileByName(trimmed)
    source = { kind: 'buffer', buffer, fileName: name }
  }

  let content: string
  const fileName = source.fileName

  if (source.kind === 'buffer') {
    const { buffer } = source
    // 钉盘原始文件若本身就是图片：按二进制原样落盘/返回原生图片块，避免转 UTF-8 乱码
    const imageMime = detectImageMime(buffer, null, fileName)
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
  } else {
    content = source.content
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
