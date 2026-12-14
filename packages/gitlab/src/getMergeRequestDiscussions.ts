import { getGitlabConfig } from './config'
import type { Discussion } from './discussionTypes'

/**
 * 获取指定 MR 的所有 discussion threads（含评论、位置、resolve 状态）。
 * 自动分页拉取全量（per_page=100，按 X-Next-Page 循环翻页）。
 * @param projectId GitLab 项目 ID（URL 编码）
 * @param mrIid MR 内部编号
 * @returns discussion 列表（每个含 notes 数组）
 */
export const getMergeRequestDiscussions = async (
  projectId: string,
  mrIid: string | number,
): Promise<Discussion[]> => {
  const { API_BASE, TOKEN } = await getGitlabConfig()
  const all: Discussion[] = []
  let page = 1

  while (true) {
    const res = await fetch(
      `${API_BASE}/projects/${projectId}/merge_requests/${mrIid}/discussions?per_page=100&page=${page}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${TOKEN}` },
      },
    )

    if (!res.ok) {
      const text = await res.text()
      throw new Error(`获取 MR discussions 失败：${res.status} ${res.statusText} - ${text}`)
    }

    all.push(...((await res.json()) as Discussion[]))

    const next = res.headers.get('X-Next-Page')
    if (!next) break
    page = Number(next)
  }

  return all
}
