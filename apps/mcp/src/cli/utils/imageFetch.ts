/**
 * 多模态图片拉取与提取工具：
 * - 从 Markdown / HTML 中提取图片 URL（去重、保序、HTML 实体反转义）
 * - 下载图片并做安全校验（magic bytes / MIME 白名单 / 单图大小上限 / 单次数量上限 / 超时）
 * - 封装 MediaResult，由 toolResult.ts 自动展开为 MCP 原生 image content blocks
 */

/** 支持透传给多模态模型的栅格图片 MIME 白名单。 */
export const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** 单张图片大小上限（5MB，避免撑爆 MCP 上下文）。 */
export const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** 单次工具调用返回图片数量上限。 */
export const DEFAULT_MAX_IMAGES = 8

/** 单张图片下载超时（15 秒）。 */
export const DEFAULT_IMAGE_TIMEOUT_MS = 15_000

/** MCP 原生图片块载荷。 */
export interface McpImageAttachment {
  data: string
  mimeType: string
  label?: string
}

/** 写入文本 JSON 的图片元信息（便于模型或纯文本环境追踪来源与失败原因）。 */
export interface ImageMeta {
  index?: number
  source: string
  url?: string
  mimeType?: string
  bytes?: number
  status: 'loaded' | 'skipped' | 'failed'
  reason?: string
}

/** 携带多模态图片附件的脚本返回值包装。 */
export interface MediaResult<T = unknown> {
  __easyworkMedia: true
  data: T
  images: McpImageAttachment[]
}

/** 包装带图片附件的返回值；无图片时仍包装，由 toolResult 决定是否附带 image blocks。 */
export function withImages<T>(data: T, images: McpImageAttachment[]): MediaResult<T> {
  return { __easyworkMedia: true, data, images }
}

/** 判断返回值是否为 MediaResult。 */
export function isMediaResult(value: unknown): value is MediaResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__easyworkMedia' in value &&
    (value as Record<string, unknown>).__easyworkMedia === true &&
    'data' in value &&
    Array.isArray((value as Record<string, unknown>).images)
  )
}

/** 反转义常见 HTML 实体（主要用于 HTML img src 里的 &amp;）。 */
export function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
}

/**
 * 通过文件魔数识别图片 MIME（优先于 header 与后缀，可拦截登录页 HTML 等非图片响应）。
 * @param buf 二进制数据
 * @returns 识别出的 MIME；非支持的图片格式返回 null
 */
export function detectImageMimeFromBuffer(buf: Buffer): string | null {
  if (buf.length < 4) return null
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png'
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg'
  }
  // GIF: GIF87a / GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif'
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

/** 从 Content-Type 或文件名推断受支持的图片 MIME。 */
export function detectImageMime(
  buf: Buffer,
  contentType?: string | null,
  urlOrName?: string,
): string | null {
  const fromMagic = detectImageMimeFromBuffer(buf)
  if (fromMagic) return fromMagic

  const normalizedCt = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (normalizedCt === 'image/jpg') return 'image/jpeg'
  if (SUPPORTED_IMAGE_MIMES.has(normalizedCt)) return normalizedCt

  // 若响应明确是文本/HTML/JSON，绝不按后缀误判为图片
  if (
    normalizedCt.startsWith('text/') ||
    normalizedCt.includes('html') ||
    normalizedCt.includes('json') ||
    normalizedCt.includes('xml')
  ) {
    return null
  }

  // 检查内容开头是否像 HTML/JSON
  const head = buf.subarray(0, 64).toString('utf8').trimStart().toLowerCase()
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) {
    return null
  }

  if (urlOrName) {
    const clean = urlOrName.split('?')[0]?.split('#')[0]?.toLowerCase() ?? ''
    if (clean.endsWith('.png')) return 'image/png'
    if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg'
    if (clean.endsWith('.gif')) return 'image/gif'
    if (clean.endsWith('.webp')) return 'image/webp'
  }
  return null
}

/** 提取出的图片引用。 */
export interface ExtractedImageRef {
  url: string
  alt: string
}

/**
 * 从文本（Markdown 或 HTML）中提取图片 URL，保留出现顺序并按 URL 去重。
 * 支持 `![alt](url)`、`![alt](<url>)`、`![alt](url "title")` 与 `<img ... src="...">`。
 */
export function extractImageUrls(text: string): ExtractedImageRef[] {
  if (!text) return []
  const matches: Array<{ index: number; url: string; alt: string }> = []

  // Markdown: ![alt](url) 或 ![alt](<url> "title")
  const mdRe = /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g
  let m: RegExpExecArray | null
  while ((m = mdRe.exec(text)) !== null) {
    const rawUrl = (m[2] ?? m[3] ?? '').trim()
    if (rawUrl) {
      matches.push({ index: m.index, url: decodeHtmlEntities(rawUrl), alt: m[1] ?? '' })
    }
  }

  // HTML: <img ... src="..." ...>
  const imgRe = /<img\b[^>]*>/gi
  while ((m = imgRe.exec(text)) !== null) {
    const tag = m[0]
    const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i)
    const rawUrl = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? '').trim()
    if (!rawUrl) continue
    const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
    const alt = decodeHtmlEntities(altMatch?.[1] ?? altMatch?.[2] ?? '')
    matches.push({ index: m.index, url: decodeHtmlEntities(rawUrl), alt })
  }

  matches.sort((a, b) => a.index - b.index)
  const seen = new Set<string>()
  const out: ExtractedImageRef[] = []
  for (const item of matches) {
    if (seen.has(item.url)) continue
    seen.add(item.url)
    out.push({ url: item.url, alt: item.alt })
  }
  return out
}

/** 图片拉取入参。 */
export interface FetchImageItem {
  url: string
  source: string
  label?: string
  headers?: Record<string, string>
}

/** 图片批量拉取选项。 */
export interface FetchImagesOptions {
  maxImages?: number
  maxBytes?: number
  timeoutMs?: number
  fetcher?: typeof fetch
}

/**
 * 批量下载图片并转为 MCP image attachments。
 * 单张下载失败或非图片响应不会抛错，而是记入 metas 供调用方降级展示。
 */
export async function fetchImagesBatch(
  items: FetchImageItem[],
  opts: FetchImagesOptions = {},
): Promise<{ attachments: McpImageAttachment[]; metas: ImageMeta[] }> {
  const maxImages = opts.maxImages ?? DEFAULT_MAX_IMAGES
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES
  const timeoutMs = opts.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS
  const fetcher = opts.fetcher ?? fetch

  const attachments: McpImageAttachment[] = []
  const metas: ImageMeta[] = []

  // 去重（按 url）
  const deduped: FetchImageItem[] = []
  const seenUrls = new Set<string>()
  for (const item of items) {
    if (!item.url || seenUrls.has(item.url)) continue
    seenUrls.add(item.url)
    deduped.push(item)
  }

  const toFetch = deduped.slice(0, maxImages)
  const skipped = deduped.slice(maxImages)

  const settled = await Promise.all(
    toFetch.map(async (item) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await fetcher(item.url, {
          headers: item.headers,
          signal: controller.signal,
        })
        if (!res.ok) {
          return {
            meta: {
              source: item.source,
              url: item.url,
              status: 'failed' as const,
              reason: `HTTP ${res.status} ${res.statusText}`,
            },
          }
        }
        const contentType = res.headers.get('content-type')
        const contentLengthHeader = res.headers.get('content-length')
        if (contentLengthHeader && Number(contentLengthHeader) > maxBytes) {
          return {
            meta: {
              source: item.source,
              url: item.url,
              bytes: Number(contentLengthHeader),
              status: 'skipped' as const,
              reason: `图片体积超限（>${Math.round(maxBytes / 1024 / 1024)}MB）`,
            },
          }
        }
        const buf = Buffer.from(await res.arrayBuffer())
        if (buf.length === 0) {
          return {
            meta: {
              source: item.source,
              url: item.url,
              bytes: 0,
              status: 'failed' as const,
              reason: '响应为空',
            },
          }
        }
        if (buf.length > maxBytes) {
          return {
            meta: {
              source: item.source,
              url: item.url,
              bytes: buf.length,
              status: 'skipped' as const,
              reason: `图片体积超限（${buf.length} bytes > ${maxBytes}）`,
            },
          }
        }
        const mimeType = detectImageMime(buf, contentType, item.url)
        if (!mimeType) {
          return {
            meta: {
              source: item.source,
              url: item.url,
              bytes: buf.length,
              status: 'failed' as const,
              reason: `非受支持的图片响应（Content-Type: ${contentType ?? 'unknown'}）`,
            },
          }
        }
        return {
          attachment: {
            data: buf.toString('base64'),
            mimeType,
            label: item.label ?? item.source,
          },
          meta: {
            source: item.source,
            url: item.url,
            mimeType,
            bytes: buf.length,
            status: 'loaded' as const,
          },
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return {
          meta: {
            source: item.source,
            url: item.url,
            status: 'failed' as const,
            reason: controller.signal.aborted ? `下载超时（>${timeoutMs}ms）` : msg,
          },
        }
      } finally {
        clearTimeout(timer)
      }
    }),
  )

  for (const r of settled) {
    if (r.attachment) {
      const idx = attachments.length + 1
      attachments.push(r.attachment)
      metas.push({ index: idx, ...r.meta })
    } else {
      metas.push(r.meta)
    }
  }

  for (const item of skipped) {
    metas.push({
      source: item.source,
      url: item.url,
      status: 'skipped',
      reason: `超过单次图片上限（最多 ${maxImages} 张）`,
    })
  }

  return { attachments, metas }
}
