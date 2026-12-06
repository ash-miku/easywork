/**
 * GitLab Markdown 内嵌图片解析与拉取工具。
 * - 把 GitLab 相对路径 `/uploads/...` 补全为项目完整 URL
 * - 仅对同源 GitLab URL 附加 Authorization Bearer，不向外域泄露 token
 */
import { getGitlabConfig } from '@easywork/gitlab'
import {
  extractImageUrls,
  fetchImagesBatch,
  type FetchImageItem,
  type ImageMeta,
  type McpImageAttachment,
} from './imageFetch'

/**
 * 将 GitLab Markdown 里的图片引用解析为绝对 URL。
 * @param rawUrl 原始 URL（可为 `https://...` 或 `/uploads/...`）
 * @param projectWebBase 项目主页 URL（如 `https://gitlab.example.com/group/repo`）
 */
export function resolveGitlabImageUrl(rawUrl: string, projectWebBase?: string): string | null {
  const trimmed = rawUrl.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (trimmed.startsWith('/uploads/') && projectWebBase) {
    return `${projectWebBase.replace(/\/+$/, '')}${trimmed}`
  }
  if (trimmed.startsWith('/') && projectWebBase) {
    try {
      const origin = new URL(projectWebBase).origin
      return `${origin}${trimmed}`
    } catch {
      return null
    }
  }
  return null
}

/** 根据 MR web_url 或 apiBase + projectId 推导项目 Web 根地址。 */
export function deriveProjectWebBase(
  projectId: string,
  mrWebUrl?: string,
  apiBase?: string,
): string | undefined {
  if (mrWebUrl) {
    const stripped = mrWebUrl.replace(/\/(?:-\/)?merge_requests\/\d+.*$/, '')
    if (stripped && stripped !== mrWebUrl) return stripped
  }
  if (apiBase) {
    const origin = apiBase.replace(/\/api\/v4\/?$/, '')
    const decodedPath = decodeURIComponent(projectId)
    if (decodedPath && !/^\d+$/.test(decodedPath)) {
      return `${origin}/${decodedPath}`
    }
  }
  return undefined
}

/**
 * 从一组带来源标记的 Markdown 文本中提取并拉取 GitLab 图片。
 */
export async function fetchGitlabMarkdownImages(
  sources: Array<{ text?: string | null; source: string; label?: string }>,
  ctx: {
    projectId: string
    mrWebUrl?: string
    fetcher?: typeof fetch
  },
): Promise<{ attachments: McpImageAttachment[]; metas: ImageMeta[] }> {
  // 先判断是否存在任何图片引用，没有就不触发额外 config/fetch
  const rawRefs: Array<{ url: string; source: string; label?: string }> = []
  for (const s of sources) {
    if (!s.text) continue
    for (const ref of extractImageUrls(s.text)) {
      rawRefs.push({ url: ref.url, source: s.source, label: s.label ?? ref.alt ?? s.source })
    }
  }
  if (rawRefs.length === 0) return { attachments: [], metas: [] }

  let apiBase = ''
  let token = ''
  try {
    const cfg = await getGitlabConfig()
    apiBase = cfg.API_BASE
    token = cfg.TOKEN
  } catch {
    // 无 token 时仍尝试拉取公开外链图片
  }

  const projectWebBase = deriveProjectWebBase(ctx.projectId, ctx.mrWebUrl, apiBase)
  let gitlabOrigin = ''
  try {
    gitlabOrigin = projectWebBase ? new URL(projectWebBase).origin : new URL(apiBase).origin
  } catch {
    // 忽略无效 URL
  }

  const items: FetchImageItem[] = []
  for (const ref of rawRefs) {
    const resolved = resolveGitlabImageUrl(ref.url, projectWebBase)
    if (!resolved) continue
    let headers: Record<string, string> | undefined
    if (token && gitlabOrigin) {
      try {
        if (new URL(resolved).origin === gitlabOrigin) {
          headers = { Authorization: `Bearer ${token}` }
        }
      } catch {
        // 忽略无效 URL
      }
    }
    items.push({
      url: resolved,
      source: ref.source,
      label: ref.label,
      headers,
    })
  }

  if (items.length === 0) return { attachments: [], metas: [] }
  return fetchImagesBatch(items, { fetcher: ctx.fetcher })
}
