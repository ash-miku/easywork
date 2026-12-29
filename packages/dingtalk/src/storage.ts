/** 搜索结果条目。 */
export interface SearchDentry {
  dentryUuid: string
  name: string
  type?: string
  spaceId?: string
  /** 钉盘文件 ID（downloadInfos/query 用）。搜索接口不一定返回。 */
  id?: string
}

/** 空间信息。 */
export interface DriveSpace {
  spaceId: string
  spaceName: string
  spaceType: string
}

/** 文件/文件夹条目。 */
export interface StorageDentry {
  id: string
  spaceId: string
  parentId: string
  type: string
  name: string
  dentryUuid?: string
}

/**
 * 搜索钉盘文件（POST /v2.0/storage/dentries/search）。
 *
 * 需要权限：`Storage.Dentry.Search`
 *
 * @param keyword 搜索关键词
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @param maxResults 最大返回数（默认 20，最大 50）
 * @returns 搜索结果列表，每项含 dentryUuid + name
 */
export async function searchDentries(
  keyword: string,
  corpToken: string,
  unionId: string,
  maxResults = 20,
): Promise<SearchDentry[]> {
  const params = new URLSearchParams({ operatorId: unionId })
  const res = await fetch(
    `https://api.dingtalk.com/v2.0/storage/dentries/search?${params.toString()}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-acs-dingtalk-access-token': corpToken,
      },
      body: JSON.stringify({
        keyword,
        option: { maxResults },
      }),
    },
  )
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`搜索钉盘文件失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { items?: SearchDentry[] }
  return data.items ?? []
}

/**
 * 获取钉盘空间列表（GET /v1.0/drive/spaces）。
 *
 * 需要权限：`Drive.Space.Read`
 *
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @param spaceType 空间类型（默认 `org` 企业空间）
 * @param maxResults 分页大小（默认 50）
 * @returns 空间列表
 */
export async function listSpaces(
  corpToken: string,
  unionId: string,
  spaceType = 'org',
  maxResults = 50,
): Promise<DriveSpace[]> {
  const params = new URLSearchParams({ unionId, spaceType, maxResults: String(maxResults) })
  const res = await fetch(`https://api.dingtalk.com/v1.0/drive/spaces?${params.toString()}`, {
    headers: { 'x-acs-dingtalk-access-token': corpToken },
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取钉盘空间列表失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { spaces?: DriveSpace[] }
  return data.spaces ?? []
}

/**
 * 获取空间内文件/文件夹列表（GET /v1.0/storage/spaces/{spaceId}/dentries）。
 *
 * 需要权限：`企业存储文件读权限`
 *
 * @param spaceId 空间 ID
 * @param parentId 父目录 ID（根目录传 `0`）
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @param maxResults 每页条目数（默认 50，最大 50）
 * @returns 文件/文件夹列表
 */
export async function listDentries(
  spaceId: string,
  parentId: string,
  corpToken: string,
  unionId: string,
  maxResults = 50,
): Promise<StorageDentry[]> {
  const params = new URLSearchParams({
    parentId,
    maxResults: String(maxResults),
    unionId,
  })
  const res = await fetch(
    `https://api.dingtalk.com/v1.0/storage/spaces/${spaceId}/dentries?${params.toString()}`,
    { headers: { 'x-acs-dingtalk-access-token': corpToken } },
  )
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取文件列表失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as { dentries?: StorageDentry[] }
  return data.dentries ?? []
}

/** 文件下载信息（Header 加签方式）。 */
export interface DownloadInfo {
  /** OSS 下载 URL（取 resourceUrls[0]）。 */
  resourceUrl: string
  /** 下载所需的请求头（Header 加签）。 */
  headers: Record<string, string>
}

/**
 * 获取文件下载信息（POST /v1.0/storage/spaces/{spaceId}/dentries/{dentryId}/downloadInfos/query）。
 *
 * 需要权限：`企业存储文件下载信息读权限`
 *
 * @param spaceId 空间 ID
 * @param dentryId 文件 ID
 * @param corpToken 企业 access_token
 * @param unionId 操作人 unionId
 * @returns { resourceUrl, headers }
 */
export async function getDownloadInfos(
  spaceId: string,
  dentryId: string,
  corpToken: string,
  unionId: string,
): Promise<DownloadInfo> {
  const res = await fetch(
    `https://api.dingtalk.com/v1.0/storage/spaces/${spaceId}/dentries/${dentryId}/downloadInfos/query?unionId=${unionId}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-acs-dingtalk-access-token': corpToken,
      },
      body: JSON.stringify({ option: { version: 1, preferIntranet: false } }),
    },
  )
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`获取文件下载信息失败：${res.status} ${res.statusText} - ${text}`)
  }
  const data = (await res.json()) as {
    protocol?: string
    headerSignatureInfo?: { resourceUrls?: string[]; headers?: Record<string, string> }
  }
  const info = data.headerSignatureInfo
  if (!info?.resourceUrls?.[0] || !info.headers) {
    throw new Error('获取文件下载信息失败：响应缺少 resourceUrls 或 headers')
  }
  return { resourceUrl: info.resourceUrls[0], headers: info.headers }
}

/**
 * 用下载信息中的 URL + headers 下载文件原始内容（Header 加签方式）。
 * @param resourceUrl OSS 下载 URL
 * @param headers Header 加签请求头
 * @returns 文件二进制内容（Buffer）
 */
export async function fetchFile(
  resourceUrl: string,
  headers: Record<string, string>,
): Promise<Buffer> {
  const res = await fetch(resourceUrl, { headers })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`下载文件失败：${res.status} ${res.statusText} - ${text}`)
  }
  const arrayBuffer = await res.arrayBuffer()
  return Buffer.from(arrayBuffer)
}

/**
 * 根据 dentryUuid 直接下载钉盘原始文件（dentryUuid → spaceId+dentryId → OSS 下载）。
 *
 * 适用于链接或 ID 指向钉盘上传文件（如图片、PDF、Office 文档等）且在线导出不支持时的降级路径。
 *
 * @param dentryUuid 文件 dentryUuid
 * @returns 文件二进制内容（Buffer）
 */
export async function downloadFileByDentryUuid(dentryUuid: string): Promise<Buffer> {
  const { getCorpAccessToken, getDingtalkUserToken } = await import('./config')
  const { resolveDentryId } = await import('./exportDoc')

  const { unionId } = await getDingtalkUserToken()
  if (!unionId) throw new Error('缺少 unionId。请重新调 dingtalk_login 工具。')
  const { accessToken: corpToken } = await getCorpAccessToken()

  const { spaceId, dentryId } = await resolveDentryId(dentryUuid, corpToken, unionId)
  const downloadInfo = await getDownloadInfos(spaceId, dentryId, corpToken, unionId)
  return fetchFile(downloadInfo.resourceUrl, downloadInfo.headers)
}

/**
 * 通过文件名称搜索并下载钉盘原始文件（高层函数）。
 *
 * 内部流程：搜索文件 → 解析 spaceId+dentryId → 获取下载信息 → 下载。
 * 与 exportDocByName 的区别：本函数下载**原始文件**（不做格式转换），
 * 适用于钉盘上传的 .docx/.pdf/.xlsx 等文件。
 *
 * 需要权限：`Storage.Dentry.Search` + `知识库文档读权限` + `企业存储文件下载信息读权限`。
 *
 * @param name 文件名称关键词
 * @returns { name, buffer } 文件名 + 二进制内容
 * @throws 若未登录、搜索无结果、解析失败、或下载失败
 */
export async function downloadFileByName(name: string): Promise<{ name: string; buffer: Buffer }> {
  const { getCorpAccessToken, getDingtalkUserToken } = await import('./config')
  const { resolveDentryId } = await import('./exportDoc')

  const { unionId } = await getDingtalkUserToken()
  if (!unionId) throw new Error('缺少 unionId。请重新调 dingtalk_login 工具。')
  const { accessToken: corpToken } = await getCorpAccessToken()

  const results = await searchDentries(name, corpToken, unionId)
  if (results.length === 0) {
    throw new Error(`搜索无结果：未找到名称含 "${name}" 的文件`)
  }
  const first = results[0]
  process.stderr.write(
    `搜索到 ${results.length} 条结果，使用第一个：${first.name} (${first.dentryUuid})\n`,
  )

  // dentryUuid → spaceId + dentryId
  const { spaceId, dentryId } = await resolveDentryId(first.dentryUuid, corpToken, unionId)

  // 尝试 OSS 原始下载；unsupported file type → 在线文档，降级到 export 转换
  try {
    const downloadInfo = await getDownloadInfos(spaceId, dentryId, corpToken, unionId)
    const buffer = await fetchFile(downloadInfo.resourceUrl, downloadInfo.headers)
    return { name: first.name, buffer }
  } catch (err) {
    const msg = (err as Error).message
    if (!msg.includes('operationNotSupported')) throw err
    process.stderr.write('OSS 不支持此文件类型，降级到 export 路径...\n')
    const { exportDocToMarkdown } = await import('./exportDoc')
    const md = await exportDocToMarkdown(first.dentryUuid)
    return { name: `${first.name}.md`, buffer: Buffer.from(md, 'utf8') }
  }
}
