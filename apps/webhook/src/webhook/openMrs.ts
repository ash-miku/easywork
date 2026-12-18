export interface OpenMrRef {
  projectId: string
  mrIid: number
  webUrl?: string
  title?: string
}

export interface OpenMrsDeps {
  /** 注入 GitLab 配置 fetcher（生产用 getGitlabConfig） */
  getGitlabConfig: () => Promise<{ API_BASE: string; TOKEN: string }>
  /** 注入 fetch（测试用）；缺省用全局 fetch */
  fetcher?: (
    input: string,
    init?: { method: string; headers: Record<string, string> },
  ) => Promise<{
    ok: boolean
    status?: number
    statusText?: string
    json: () => Promise<unknown>
    text?: () => Promise<string>
  }>
}

/**
 * 按 Teambition 短编号全局查询标题匹配的未合并 MR（跨全部项目，scope=all，需 admin token）。
 * 用于聚合门：同短编号存在未合并 MR 时暂不流转任务，全部合并后再流转。
 * @param tbId 任务短编号（如 LTNQ-1234）
 * @param deps getGitlabConfig + 可选 fetcher 注入
 * @returns open MR 列表（含 project/iid/web_url/title）
 */
export const listOpenMrsByTbId = async (tbId: string, deps: OpenMrsDeps): Promise<OpenMrRef[]> => {
  if (!tbId) return []
  const { API_BASE, TOKEN } = await deps.getGitlabConfig()
  const url = `${API_BASE}/merge_requests?scope=all&state=opened&in=title&search=${encodeURIComponent(tbId)}&per_page=100`
  const fetchFn = deps.fetcher ?? fetch
  const res = await fetchFn(url, { method: 'GET', headers: { Authorization: `Bearer ${TOKEN}` } })

  if (!res.ok) {
    const text = res.text ? await res.text() : ''
    throw new Error(`查询关联 open MR 失败：${res.status} ${res.statusText} - ${text}`)
  }

  const arr = (await res.json()) as Array<{
    iid: number
    project_id: string | number
    web_url?: string
    title?: string
  }>
  return arr.map((mr) => ({
    projectId: String(mr.project_id),
    mrIid: mr.iid,
    webUrl: mr.web_url,
    title: mr.title,
  }))
}
