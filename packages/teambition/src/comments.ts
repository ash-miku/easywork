/**
 * Teambition 任务评论拉取与评论附件下载（纯库，无 CLI 副作用）。
 *
 * 评论来自活动流接口（GET /v3/task/{taskId}/activity/list，action=comment），
 * content 为 JSON 字符串：{ comment, renderMode, attachments, files }。
 * - comment：评论正文（markdown 或富文本，由 renderMode 区分）
 * - attachments：富文本评论的内联附件（数组形态：fileName/downloadUrl 等；渲染签名链接可直接下载）
 * - files：评论文件附件的 fileToken（即项目文件 workId）
 * 文件下载走 GET /v3/work/query?workIds=…&needSign=true 换签名下载链接，
 * 需应用开通 tb-core:teambition:work:get 权限（未开通时接口返回 403，以返回值表达）。
 */
import { request, type RequestOptions } from './request'
import { downloadTo, type RtfDownloadItem, type RtfDownloadReport } from './rtfAttachments'

/** 单条任务评论（activity/list 的 comment 条目，content 已解析）。 */
export interface TbTaskComment {
  /** 评论活动 id */
  id: string
  /** 创建人 id */
  creatorId: string
  /** 创建时间（ISO） */
  createTime: string
  /** 正文格式：markdown / html（富文本）等 */
  renderMode?: string
  /** 评论正文原文 */
  content: string
  /** 富文本评论的内联附件（原样透出，形态以实际返回为准） */
  attachments: unknown[]
  /** 评论文件附件的 fileToken（项目文件 workId） */
  files: string[]
}

type RequestFn = (path: string, options?: RequestOptions) => Promise<unknown>

/**
 * 解析评论 activity 的 content JSON：提取正文/格式/附件/文件 token。
 * @param raw activity 条目的 content 字符串
 * @returns 非法/空 JSON 返回 null
 */
export const parseCommentContent = (
  raw: string | undefined | null,
): { comment: string; renderMode?: string; attachments: unknown[]; files: string[] } | null => {
  if (!raw) return null
  try {
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object') return null
    return {
      comment: typeof obj.comment === 'string' ? obj.comment : '',
      renderMode: typeof obj.renderMode === 'string' ? obj.renderMode : undefined,
      attachments: Array.isArray(obj.attachments) ? obj.attachments : [],
      files: Array.isArray(obj.files) ? obj.files.map(String) : [],
    }
  } catch {
    return null
  }
}

/**
 * 拉取任务全部评论（活动流 action=comment，自动翻页）。
 * @param taskId 任务长 id
 * @param options.requestFn 请求函数（默认包内 request，测试注入）
 * @param options.pageSize 单页大小（默认 100）
 * @returns 按返回顺序的评论列表
 */
export const getTaskComments = async (
  taskId: string,
  options: { requestFn?: RequestFn; pageSize?: number } = {},
): Promise<TbTaskComment[]> => {
  if (!taskId) {
    throw new Error('taskId 不能为空')
  }
  const req = options.requestFn ?? request
  const pageSize = options.pageSize ?? 100

  const comments: TbTaskComment[] = []
  let pageToken = ''
  for (;;) {
    const qs = new URLSearchParams({ pageSize: String(pageSize), actions: 'comment' })
    if (pageToken) qs.set('pageToken', pageToken)
    const data = (await req(`/v3/task/${taskId}/activity/list?${qs}`)) as {
      result?: Array<Record<string, unknown>>
      pageToken?: string
    }
    for (const item of data?.result ?? []) {
      const parsed = parseCommentContent(
        typeof item.content === 'string' ? item.content : undefined,
      )
      if (!parsed) continue
      comments.push({
        id: String(item.id ?? ''),
        creatorId: String(item.creatorId ?? ''),
        createTime: String(item.createTime ?? ''),
        renderMode: parsed.renderMode,
        content: parsed.comment,
        attachments: parsed.attachments,
        files: parsed.files,
      })
    }
    const next = data?.pageToken
    if (!next || next === pageToken) break
    pageToken = next
  }
  return comments
}

/** 评论文件附件的下载信息（work/query 返回的精简形态）。 */
export interface CommentFileDownloadItem extends RtfDownloadItem {
  /** 文件 id（fileToken/workId） */
  id: string
  /** 文件名（接口未返回时回退 fileToken） */
  fileName: string
  /** 字节数（接口返回时携带） */
  fileSize?: number
}

/**
 * 用评论附件 fileToken 换签名下载信息（GET /v3/work/query?needSign=true）。
 * 需应用开通 tb-core:teambition:work:get 权限；未开通时抛错（errorMessage 含 403/scope 信息）。
 * @param fileTokens 评论 files 里的 fileToken 列表
 * @param options.requestFn 请求函数（默认包内 request，测试注入）
 * @returns 下载项列表（downloadUrl 已是签名公网链接）
 */
export const getCommentFileDownloadInfos = async (
  fileTokens: string[],
  options: { requestFn?: RequestFn } = {},
): Promise<CommentFileDownloadItem[]> => {
  const tokens = [...new Set(fileTokens.filter(Boolean))]
  if (tokens.length === 0) return []
  const req = options.requestFn ?? request

  const data = (await req(`/v3/work/query?workIds=${tokens.join(',')}&needSign=true`)) as {
    result?: Array<Record<string, unknown>>
    code?: number
    errorMessage?: string
  }
  if (data?.code && data.code !== 200) {
    throw new Error(`获取文件下载信息失败（HTTP ${data.code}）：${data.errorMessage ?? '未知错误'}`)
  }
  return (data?.result ?? []).map((w) => ({
    id: String(w.id ?? ''),
    fileName: String(w.fileName ?? w.name ?? w.id ?? ''),
    fileSize: typeof w.fileSize === 'number' ? w.fileSize : undefined,
    localName: String(w.fileName ?? w.name ?? w.id ?? ''),
    downloadUrl: String(w.downloadUrl ?? ''),
  }))
}

/**
 * 下载评论附件（评论文件 + 富文本内联附件）到 dir。并发执行，单个失败只记录不阻断。
 * @param comments 评论列表（getTaskComments 返回）
 * @param dir 落盘目录（不存在则递归创建）
 * @param options.requestFn work/query 请求函数（默认包内 request，测试注入）
 * @param options.fetchFn 下载用 fetch（默认全局 fetch，测试注入）
 * @param options.usedNames 跨调用共享的已占用文件名集合（与任务字段下载共用目录时防覆盖）
 * @returns { files: 评论文件下载报告; inline: 富文本附件下载报告; skipped: 未能换到下载链接的 fileToken }
 */
export const downloadCommentAttachments = async (
  comments: TbTaskComment[],
  dir: string,
  options: {
    requestFn?: RequestFn
    fetchFn?: typeof fetch
    usedNames?: Set<string>
  } = {},
): Promise<{
  files: RtfDownloadReport
  inline: RtfDownloadReport
  skipped: Array<{ file: string; reason: string }>
}> => {
  const usedNames = options.usedNames ?? new Set<string>()
  const skipped: Array<{ file: string; reason: string }> = []

  // 1. 评论文件附件：fileToken → 签名链接（权限不足等接口级失败整批跳过并说明原因）
  const tokens = comments.flatMap((c) => c.files)
  let items: CommentFileDownloadItem[] = []
  let queryFailed: string | null = null
  if (tokens.length > 0) {
    try {
      items = await getCommentFileDownloadInfos(tokens, { requestFn: options.requestFn })
    } catch (err) {
      queryFailed = (err as Error).message
    }
  }
  const files: RtfDownloadReport = { downloaded: [], failed: [] }
  if (queryFailed) {
    skipped.push(...tokens.map((t) => ({ file: t, reason: queryFailed as string })))
  } else {
    const gotIds = new Set(items.map((i) => i.id))
    for (const token of tokens) {
      if (!gotIds.has(token)) {
        skipped.push({ file: token, reason: '接口未返回该文件的下载链接' })
      }
    }
    Object.assign(
      files,
      await downloadTo(
        dir,
        items.filter((i) => i.downloadUrl),
        options.fetchFn,
        usedNames,
      ),
    )
  }

  // 2. 富文本评论内联附件：条目带 downloadUrl 时直接下载（数组形态）
  const inlineItems: RtfDownloadItem[] = comments.flatMap((c) =>
    c.attachments
      .filter(
        (a): a is Record<string, unknown> =>
          !!a &&
          typeof a === 'object' &&
          typeof (a as Record<string, unknown>).downloadUrl === 'string',
      )
      .map((a) => ({
        localName: String(a.fileName ?? a.name ?? 'attachment'),
        downloadUrl: String(a.downloadUrl),
      })),
  )
  const inline = await downloadTo(dir, inlineItems, options.fetchFn, usedNames)

  return { files, inline, skipped }
}
