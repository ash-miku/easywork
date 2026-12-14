#!/usr/bin/env node
// 拉取指定 MR 的所有评审 threads（过滤系统消息，默认只返回 unresolved）。原子工具：MR iid 显式传参。
// CLI 调试用法: node getMrThreads.js --mr-iid <iid> [--include-resolved]
import { getMergeRequestDiscussions, getMergeRequest } from '@easywork/gitlab'
import { resolveOrEncodeGitlabProjectId } from '../utils/getGitlabProjectId'
import { filterUnresolvedThreads } from '../utils/filterThreads'
import { fetchGitlabMarkdownImages } from '../utils/gitlabImages'
import { withImages } from '../utils/imageFetch'

/** MR thread 概要条目（来自 filterUnresolvedThreads）。 */
type Thread = {
  discussion_id?: string
  body?: string
  resolved?: boolean
  replies?: Array<{ body?: string }>
}

/**
 * 拉取指定 MR 的评审 threads 核心函数（可选拉取评论中的截图并返回原生 MCP image blocks）。
 * @param args 入参对象
 * @param args.mrIid MR 的 iid
 * @param args.projectId 可选的 GitLab 项目 ID 或路径（缺省从当前仓库 git origin 解析）
 * @param args.includeResolved 是否包含已 resolve 的 threads（默认 false）
 * @param args.includeImages 是否拉取评论正文与回复中的内嵌图片（默认 true）
 * @returns { mr, threads, total, unresolved, images? }（含图片时经 MediaResult 返回）
 */
export async function getMrThreads(args: {
  mrIid: number
  projectId?: string | number
  includeResolved?: boolean
  includeImages?: boolean
}): Promise<unknown> {
  if (args.mrIid === undefined || args.mrIid === null || !Number.isFinite(Number(args.mrIid))) {
    throw new Error(`mrIid 必须是数字：${args.mrIid}`)
  }
  const mrIid = Number(args.mrIid)
  const includeResolved = args.includeResolved === true
  const includeImages = args.includeImages !== false
  const projectId = resolveOrEncodeGitlabProjectId(args.projectId)

  console.error(`projectId : ${projectId}`)
  console.error(`mrIid    : ${mrIid}`)

  // MR 概要（web_url/title）与讨论并行拉取
  const [mr, discussions] = await Promise.all([
    getMergeRequest(projectId, mrIid) as Promise<{
      iid?: number
      web_url?: string
      title?: string
    }>,
    getMergeRequestDiscussions(projectId, mrIid),
  ])
  const threads = filterUnresolvedThreads(discussions, includeResolved) as Thread[]
  const unresolved = threads.filter((t) => !t.resolved).length

  let imageMetas: Awaited<ReturnType<typeof fetchGitlabMarkdownImages>>['metas'] = []
  let imageAttachments: Awaited<ReturnType<typeof fetchGitlabMarkdownImages>>['attachments'] = []
  if (includeImages && threads.length > 0) {
    const sources: Array<{ text?: string; source: string; label: string }> = []
    for (const t of threads) {
      const discId = t.discussion_id ?? 'thread'
      if (t.body) {
        sources.push({
          text: t.body,
          source: `discussion:${discId}`,
          label: `MR !${mrIid} 讨论 ${discId}`,
        })
      }
      for (let i = 0; i < (t.replies?.length ?? 0); i++) {
        const reply = t.replies![i]!
        if (reply.body) {
          sources.push({
            text: reply.body,
            source: `discussion:${discId}:reply-${i + 1}`,
            label: `MR !${mrIid} 讨论 ${discId} 回复 #${i + 1}`,
          })
        }
      }
    }
    const fetched = await fetchGitlabMarkdownImages(sources, {
      projectId,
      mrWebUrl: mr.web_url,
    })
    imageAttachments = fetched.attachments
    imageMetas = fetched.metas
  }

  const payload = {
    mr: {
      iid: mrIid,
      web_url: mr.web_url ?? '',
      title: mr.title ?? '',
    },
    threads,
    total: threads.length,
    unresolved,
    ...(imageMetas.length > 0 ? { images: imageMetas } : {}),
  }

  if (imageAttachments.length > 0) {
    return withImages(payload, imageAttachments)
  }
  return payload
}
