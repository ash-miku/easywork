import { getCorpAccessToken, getDingtalkUserToken } from './config'
import { searchDentries } from './storage'

/** submitExport 的返回。 */
interface SubmitExportResult {
  taskId: string
  /** 钉钉有时直接在 submit 响应里返回 downloadUrl（内容未变化时的缓存），无需轮询。 */
  downloadUrl?: string
}

/**
 * 提交文档导出任务（POST /v2.0/doc/me/export/submit）。
 * @param dentryUuid 文档 dentryUuid（URL 里 /nodes/{id} 的 id）
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @returns { taskId, downloadUrl? }
 */
export async function submitExport(
  dentryUuid: string,
  corpToken: string,
  unionId: string,
): Promise<SubmitExportResult> {
  const res = await fetch('https://api.dingtalk.com/v2.0/doc/me/export/submit', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-acs-dingtalk-access-token': corpToken,
    },
    body: JSON.stringify({
      dentryUuid,
      targetFormat: 'markdown',
      operatorId: unionId,
    }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`提交钉钉文档导出失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { taskId?: string; downloadUrl?: string }
  if (!data.taskId) throw new Error('提交钉钉文档导出失败：响应缺少 taskId')
  return { taskId: data.taskId, downloadUrl: data.downloadUrl }
}

/** queryExportTask 的返回。 */
interface QueryExportResult {
  status: string
  downloadUrl: string
}

/**
 * 查询导出任务状态（GET /v2.0/doc/me/export/task/query）。
 * @param taskId 导出任务 ID
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @returns { status, downloadUrl }
 */
export async function queryExportTask(
  taskId: string,
  corpToken: string,
  unionId: string,
): Promise<QueryExportResult> {
  const params = new URLSearchParams({ taskId, operatorId: unionId })
  const res = await fetch(
    `https://api.dingtalk.com/v2.0/doc/me/export/task/query?${params.toString()}`,
    { headers: { 'x-acs-dingtalk-access-token': corpToken } },
  )
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`查询钉钉文档导出失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { status?: string; downloadUrl?: string }
  return {
    status: data.status ?? '',
    downloadUrl: data.downloadUrl ?? '',
  }
}

/**
 * 下载导出的文档（OSS 临时链接，无需鉴权）。
 * @param downloadUrl OSS 下载 URL
 * @returns 文档内容字符串
 */
export async function downloadDoc(downloadUrl: string): Promise<string> {
  const res = await fetch(downloadUrl)
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`下载钉钉文档失败：${res.status} ${res.statusText} - ${text}`)
  }
  return res.text()
}

/**
 * 根据 dentryId + spaceId 获取 dentryUuid（GET /v2.0/doc/dentries/{dentryId}/queryDentryUuid）。
 * @param dentryId 文档 ID
 * @param spaceId 空间 ID
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @returns dentryUuid 字符串
 */
export async function resolveDentryUuid(
  dentryId: string,
  spaceId: string,
  corpToken: string,
  unionId: string,
): Promise<string> {
  const params = new URLSearchParams({ spaceId, operatorId: unionId })
  const res = await fetch(
    `https://api.dingtalk.com/v2.0/doc/dentries/${dentryId}/queryDentryUuid?${params.toString()}`,
    { headers: { 'x-acs-dingtalk-access-token': corpToken } },
  )
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取 dentryUuid 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { dentryUuid?: string }
  if (!data.dentryUuid) throw new Error('获取 dentryUuid 失败：响应缺少 dentryUuid')
  return data.dentryUuid
}

/**
 * 根据 dentryUuid 获取 spaceId 和 dentryId（GET /v2.0/doc/dentries/{dentryUuid}/queryDentryId）。
 * @param dentryUuid 文档 UUID
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @returns { spaceId, dentryId }
 */
export async function resolveDentryId(
  dentryUuid: string,
  corpToken: string,
  unionId: string,
): Promise<{ spaceId: string; dentryId: string }> {
  const params = new URLSearchParams({ operatorId: unionId })
  const res = await fetch(
    `https://api.dingtalk.com/v2.0/doc/dentries/${dentryUuid}/queryDentryId?${params.toString()}`,
    { headers: { 'x-acs-dingtalk-access-token': corpToken } },
  )
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取 dentryId 失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { spaceId?: string; dentryId?: string }
  if (!data.spaceId || !data.dentryId) {
    throw new Error('获取 dentryId 失败：响应缺少 spaceId 或 dentryId')
  }
  return { spaceId: data.spaceId, dentryId: data.dentryId }
}

const POLL_INTERVAL_MS = 1000
const POLL_MAX_ATTEMPTS = 10

/**
 * 清理钉钉导出 Markdown 中的内联 HTML 标签。
 *
 * 钉钉 export 转换器会残留大量 `<span style="...">`、`<br>` 等标签，
 * 本函数先把 `<img src="...">` 转为标准 Markdown 图片语法 `![alt](src)`，
 * 再剥离其余展示型 HTML 标签，同时保留有意义的 Markdown 语法（**bold**、~~strike~~、[]()、![]() 等）。
 */
export function cleanHtmlTags(md: string): string {
  return md
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i)
      const rawSrc = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? '').trim()
      if (!rawSrc) return ''
      const src = rawSrc.replace(/&amp;/gi, '&')
      const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
      const alt = (altMatch?.[1] ?? altMatch?.[2] ?? '').trim()
      return `![${alt}](${src})`
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<span[^>]*>/gi, '')
    .replace(/<\/span>/gi, '')
    .replace(/<\/?(?:strong|b|em|i|del|sub|sup)>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+$/gm, '')
    .trim()
}

/**
 * 导出钉钉文档为 Markdown（高层函数，内部自动取 token + 三步导出 + 下载 + 清理 HTML）。
 * @param dentryUuid 文档 dentryUuid（URL 里 /nodes/{id} 的 id）
 * @returns 清理后的 Markdown 字符串
 * @throws 若未登录、导出超时、或导出失败
 */
export async function exportDocToMarkdown(dentryUuid: string): Promise<string> {
  const { unionId } = await getDingtalkUserToken()
  if (!unionId) {
    throw new Error('缺少 unionId。请重新调 dingtalk_login 工具。')
  }
  const { accessToken: corpToken } = await getCorpAccessToken()

  // 1. 提交导出
  const submitResult = await submitExport(dentryUuid, corpToken, unionId)

  // submit 可能直接返回 downloadUrl（内容未变化时的缓存），无需轮询
  let downloadUrl = submitResult.downloadUrl

  // 2. 没有直接返回 → 轮询结果
  if (!downloadUrl) {
    let result: QueryExportResult | null = null
    for (let i = 0; i < POLL_MAX_ATTEMPTS; i++) {
      await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS))
      result = await queryExportTask(submitResult.taskId, corpToken, unionId)
      if (result.status === 'success' && result.downloadUrl) break
      if (result.status === 'failed')
        throw new Error(`钉钉文档导出失败：taskId=${submitResult.taskId}`)
    }
    if (!result || result.status !== 'success' || !result.downloadUrl) {
      throw new Error(`钉钉文档导出超时：taskId=${submitResult.taskId}`)
    }
    downloadUrl = result.downloadUrl
  }

  // 3. 下载 + 清理 HTML 标签
  return cleanHtmlTags(await downloadDoc(downloadUrl))
}

/**
 * 通过文档名称搜索并导出为 Markdown。
 *
 * 内部流程：搜索文件 → 取第一个匹配的 dentryUuid → 调 exportDocToMarkdown。
 * 需要权限：`Storage.Dentry.Search` + `Storage.File.Read`。
 *
 * @param name 文档名称关键词
 * @returns Markdown 字符串
 * @throws 若未登录、搜索无结果、或导出失败
 */
export async function exportDocByName(name: string): Promise<string> {
  const { unionId } = await getDingtalkUserToken()
  if (!unionId) {
    throw new Error('缺少 unionId。请重新调 dingtalk_login 工具。')
  }
  const { accessToken: corpToken } = await getCorpAccessToken()

  const results = await searchDentries(name, corpToken, unionId)
  if (results.length === 0) {
    throw new Error(`搜索无结果：未找到名称含 "${name}" 的文件`)
  }
  const dentryUuid = results[0].dentryUuid
  process.stderr.write(
    `搜索到 ${results.length} 条结果，使用第一个：${results[0].name} (${dentryUuid})\n`,
  )
  return exportDocToMarkdown(dentryUuid)
}
