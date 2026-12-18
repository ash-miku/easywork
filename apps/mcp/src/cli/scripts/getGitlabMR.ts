/**
 * getGitlabMR — 查询单个 GitLab MR 信息（state/title/target_branch/source_branch 等）。
 *
 * 支持显式传 projectId，缺省从当前仓库 git origin 解析。
 */
import { resolveOrEncodeGitlabProjectId } from '../utils/getGitlabProjectId'
import { getMergeRequest } from '@easywork/gitlab'
import { fetchGitlabMarkdownImages } from '../utils/gitlabImages'
import { withImages } from '../utils/imageFetch'

/**
 * 查询 MR 信息核心函数（含 description/web_url，可选拉取描述中的内嵌图片）。
 * @param args 入参对象
 * @param args.mrIid MR 的 iid（仓库内唯一数字编号）
 * @param args.projectId 可选的 GitLab 项目 ID 或路径（缺省从当前仓库 git origin 解析）
 * @param args.includeImages 是否拉取描述中的内嵌图片（默认 true）
 * @returns GitLab MR 对象（含图片时经 MediaResult 附带原生 MCP image blocks）
 */
export async function getGitlabMrInfo(args: {
  mrIid: number
  projectId?: string | number
  includeImages?: boolean
}): Promise<unknown> {
  if (args.mrIid === undefined || args.mrIid === null || !Number.isFinite(Number(args.mrIid))) {
    throw new Error(`mrIid 必须是数字：${args.mrIid}`)
  }
  const projectId = resolveOrEncodeGitlabProjectId(args.projectId)
  console.error(`projectId : ${projectId}`)
  console.error(`mrIid : ${args.mrIid}`)
  const mr = await getMergeRequest(projectId, Number(args.mrIid))

  if (args.includeImages !== false && mr.description) {
    const { attachments, metas } = await fetchGitlabMarkdownImages(
      [{ text: mr.description, source: 'mr.description', label: `MR !${args.mrIid} 描述` }],
      { projectId, mrWebUrl: mr.web_url },
    )
    const payload = metas.length > 0 ? { ...mr, images: metas } : mr
    if (attachments.length > 0) {
      return withImages(payload, attachments)
    }
    return payload
  }

  return mr
}
